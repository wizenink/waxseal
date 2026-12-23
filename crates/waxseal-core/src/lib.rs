//! waxseal-core: deterministic, AI-resistant watermarking and forensic hashing for
//! identity-document images.
//!
//! The crate never decodes or encodes image files. It operates on a raw RGBA8 buffer
//! (`width × height × 4`) that the browser decoded, and mutates it in place. That keeps
//! the `.wasm` small and leaves EXIF-free re-encoding to the browser.
//!
//! Pipeline order (see [`mark`]):
//! 1. optional grayscale + contrast normalization
//! 2. opaque redactions (signature, support number, MRZ…)
//! 3. seeded text field + micro-lines rasterized into coverage masks
//! 4. non-uniform blend of both masks
//! 5. mask-correlated grain
//! 6. optional invisible 64-bit payload (DCT)
//! 7. pHash + dHash of the final pixels
//!
//! Every random choice comes from the `seed`, so an export can be regenerated from
//! `(source pixels, text, seed, options)` bit for bit.

mod filters;
mod font;
mod geometry;
mod hash;
mod ident;
mod raster;
mod rng;
mod stego;

use wasm_bindgen::prelude::*;

pub use geometry::NormRect;
pub use hash::{dhash, hamming, phash};

/// Benchmarking hook: payload extraction with an explicit per-block vote clip.
#[doc(hidden)]
pub fn __extract_with_clip(px: &[u8], w: usize, h: usize, layout_key: u64, clip: f32) -> (u64, f32) {
    let e = stego::extract_with_clip(px, w, h, layout_key, clip);
    (e.payload, e.confidence)
}
pub use ident::{derive, layout_key, short_id_from_payload, Identity};
pub use stego::{Extracted, LEGACY_LAYOUT};

// ───────────────────────────── Native Rust API ─────────────────────────────

#[derive(Clone, Debug)]
pub struct Options {
    pub grayscale: bool,
    /// Contrast stretch; only applies together with `grayscale`.
    pub normalize: bool,
    /// Overall watermark strength, 0..1.
    pub intensity: f32,
    /// Multiplier on the default text size (≈4.2 % of the short image side).
    pub text_scale: f32,
    pub micro_lines: bool,
    pub grain: bool,
    pub embed_payload: bool,
    /// Target DCT coefficient margin for the invisible payload.
    pub payload_strength: f32,
    pub redaction_rgb: [u8; 3],
}

impl Default for Options {
    fn default() -> Self {
        Self {
            grayscale: false,
            normalize: true,
            intensity: 0.5,
            text_scale: 1.0,
            micro_lines: true,
            grain: true,
            embed_payload: true,
            payload_strength: 8.0,
            // Dark grey rather than pure black: leaves headroom for the DCT payload and
            // the light ink, so redacted areas don't become dead zones for both.
            redaction_rgb: [0x1c, 0x1c, 0x1c],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Report {
    pub phash: u64,
    pub dhash: u64,
}

#[derive(Clone, Copy, Debug)]
pub struct Analysis {
    pub phash: u64,
    pub dhash: u64,
    pub payload: u64,
    pub payload_confidence: f32,
}

fn check_buffer(px: &[u8], w: usize, h: usize) -> Result<(), &'static str> {
    if w < 16 || h < 16 {
        return Err("image must be at least 16×16");
    }
    if w > 16_384 || h > 16_384 {
        return Err("image dimension exceeds 16384");
    }
    if px.len() != w * h * 4 {
        return Err("buffer length must equal width × height × 4");
    }
    Ok(())
}

/// `clamp` passes NaN through; option values from JS may be NaN or infinite.
fn finite_clamp(v: f32, lo: f32, hi: f32, default: f32) -> f32 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        default
    }
}

/// Applies the full marking pipeline in place and returns the forensic hashes.
#[allow(clippy::too_many_arguments)]
pub fn mark(
    px: &mut [u8],
    w: usize,
    h: usize,
    text: &str,
    seed: u64,
    payload: u64,
    layout_key: u64,
    redactions: &[NormRect],
    anchors: &[NormRect],
    opts: &Options,
) -> Result<Report, &'static str> {
    check_buffer(px, w, h)?;
    // A redaction that can't be placed must fail loudly, never be skipped silently.
    if redactions.iter().flatten().any(|v| !v.is_finite()) {
        return Err("redaction rectangles must be finite numbers");
    }
    let redactions: Vec<NormRect> = redactions.iter().filter_map(filters::sanitize_rect).collect();
    let anchors: Vec<NormRect> = anchors.iter().filter_map(filters::sanitize_rect).collect();
    let intensity = finite_clamp(opts.intensity, 0.0, 1.0, 0.55);
    let mut rng = rng::Rng::new(seed);

    if opts.grayscale {
        filters::grayscale(px, opts.normalize);
    }
    filters::redact(px, w, h, &redactions, opts.redaction_rgb);

    let cap_px = (w.min(h) as f32 * 0.042 * finite_clamp(opts.text_scale, 0.3, 3.0, 1.0)).max(10.0);
    let mut text_mask = raster::Mask::new(w, h);
    geometry::text_field(&mut text_mask, text, cap_px, &mut rng.fork(1));

    let mut line_mask = raster::Mask::new(w, h);
    if opts.micro_lines {
        geometry::micro_lines(&mut line_mask, &anchors, intensity, &mut rng.fork(2));
    }

    let params = filters::BlendParams {
        text_alpha: 0.15 + 0.45 * intensity,
        line_alpha: 0.25 + 0.45 * intensity,
        chroma: !opts.grayscale,
    };
    filters::blend_marks(px, w, h, &text_mask, &line_mask, &params, &mut rng.fork(3));

    if opts.grain {
        // Proximity to any mark: max of both masks, blurred, rescaled so thin strokes
        // still reach ≈1 at their centre.
        // Reuses the text plane and frees the line plane before blurring: at most three
        // w×h planes (RGBA + two masks) are ever alive. See tests/memory.rs.
        let mut prox = text_mask;
        prox.data.iter_mut().zip(&line_mask.data).for_each(|(a, &b)| *a = a.max(b));
        drop(line_mask);
        prox.box_blur((cap_px * 0.3) as usize);
        prox.data.iter_mut().for_each(|v| *v = (*v * 3.0).min(1.0));
        filters::grain(px, w, h, &prox, 0.01 + 0.035 * intensity, !opts.grayscale, &mut rng.fork(4));
    }

    if opts.embed_payload {
        stego::embed(px, w, h, payload, layout_key, finite_clamp(opts.payload_strength, 2.0, 40.0, 8.0));
    }

    Ok(Report { phash: hash::phash(px, w, h), dhash: hash::dhash(px, w, h) })
}

/// Hashes a suspect image and attempts payload extraction under each candidate layout key.
pub fn analyze_image(px: &[u8], w: usize, h: usize, layout_keys: &[u64]) -> Result<Analysis, &'static str> {
    check_buffer(px, w, h)?;
    let ex = stego::extract(px, w, h, layout_keys);
    Ok(Analysis {
        phash: hash::phash(px, w, h),
        dhash: hash::dhash(px, w, h),
        payload: ex.payload,
        payload_confidence: ex.confidence,
    })
}

// ───────────────────────────── WASM bindings ─────────────────────────────
// Hashes, seeds and payloads cross the boundary as 16-char hex strings: they are
// JSON/IndexedDB friendly and avoid u64 ↔ BigInt friction in the UI layer.

fn js_err(e: &str) -> JsError {
    JsError::new(e)
}

fn rects(flat: &[f32], what: &str) -> Result<Vec<NormRect>, JsError> {
    if !flat.len().is_multiple_of(4) {
        return Err(JsError::new(&format!("{what} must be a flat [x, y, w, h, …] array")));
    }
    Ok(flat.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect())
}

#[wasm_bindgen]
#[derive(Clone, Copy)]
pub struct MarkOptions {
    pub grayscale: bool,
    pub normalize: bool,
    pub intensity: f32,
    pub text_scale: f32,
    pub micro_lines: bool,
    pub grain: bool,
    pub embed_payload: bool,
    pub payload_strength: f32,
    /// 0xRRGGBB
    pub redaction_rgb: u32,
}

#[wasm_bindgen]
impl MarkOptions {
    #[wasm_bindgen(constructor)]
    pub fn new() -> MarkOptions {
        let d = Options::default();
        let [r, g, b] = d.redaction_rgb;
        MarkOptions {
            grayscale: d.grayscale,
            normalize: d.normalize,
            intensity: d.intensity,
            text_scale: d.text_scale,
            micro_lines: d.micro_lines,
            grain: d.grain,
            embed_payload: d.embed_payload,
            payload_strength: d.payload_strength,
            redaction_rgb: (r as u32) << 16 | (g as u32) << 8 | b as u32,
        }
    }
}

impl Default for MarkOptions {
    fn default() -> Self {
        Self::new()
    }
}

impl From<&MarkOptions> for Options {
    fn from(o: &MarkOptions) -> Self {
        Options {
            grayscale: o.grayscale,
            normalize: o.normalize,
            intensity: o.intensity,
            text_scale: o.text_scale,
            micro_lines: o.micro_lines,
            grain: o.grain,
            embed_payload: o.embed_payload,
            payload_strength: o.payload_strength,
            redaction_rgb: [(o.redaction_rgb >> 16) as u8, (o.redaction_rgb >> 8) as u8, o.redaction_rgb as u8],
        }
    }
}

#[wasm_bindgen(getter_with_clone)]
pub struct ExportIdentity {
    pub short_id: String,
    pub seed_hex: String,
    pub payload_hex: String,
    /// The vault's secret stego layout (same for every export from this salt).
    pub layout_hex: String,
}

/// Derives `short_id`, `seed` and invisible `payload` for one export.
/// `timestamp_ms` is `Date.now()`; `salt` is the local secret (≥16 bytes).
#[wasm_bindgen]
pub fn derive_identity(entity: &str, timestamp_ms: f64, salt: &[u8]) -> Result<ExportIdentity, JsError> {
    if !(timestamp_ms.is_finite() && timestamp_ms >= 0.0) {
        return Err(js_err("timestamp_ms must be a non-negative number"));
    }
    let id = ident::derive(entity, timestamp_ms as u64, salt).map_err(js_err)?;
    Ok(ExportIdentity {
        short_id: id.short_id,
        seed_hex: ident::to_hex(id.seed),
        payload_hex: ident::to_hex(id.payload),
        layout_hex: ident::to_hex(ident::layout_key(salt).map_err(js_err)?),
    })
}

#[wasm_bindgen(getter_with_clone)]
pub struct MarkReport {
    pub phash_hex: String,
    pub dhash_hex: String,
}

/// Watermarks `rgba` in place. `redactions` and `anchors` are flat arrays of normalized
/// `[x, y, w, h]` rectangles. `layout_hex` is the secret stego layout from
/// `derive_identity`; `None` uses the public legacy layout.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn watermark(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    text: &str,
    seed_hex: &str,
    payload_hex: &str,
    layout_hex: Option<String>,
    redactions: &[f32],
    anchors: &[f32],
    opts: &MarkOptions,
) -> Result<MarkReport, JsError> {
    let seed = ident::parse_hex(seed_hex).map_err(js_err)?;
    let payload = ident::parse_hex(payload_hex).map_err(js_err)?;
    let layout = match layout_hex {
        Some(h) => ident::parse_hex(&h).map_err(js_err)?,
        None => stego::LEGACY_LAYOUT,
    };
    let report = mark(
        rgba,
        width as usize,
        height as usize,
        text,
        seed,
        payload,
        layout,
        &rects(redactions, "redactions")?,
        &rects(anchors, "anchors")?,
        &Options::from(opts),
    )
    .map_err(js_err)?;
    Ok(MarkReport { phash_hex: ident::to_hex(report.phash), dhash_hex: ident::to_hex(report.dhash) })
}

#[wasm_bindgen(getter_with_clone)]
pub struct ImageAnalysis {
    pub phash_hex: String,
    pub dhash_hex: String,
    pub payload_hex: String,
    /// The short ID encoded in the payload's top 40 bits. Only meaningful when
    /// `payload_confidence` is clearly above 0.
    pub payload_short_id: String,
    pub payload_confidence: f32,
}

/// Verification mode: hashes a suspected leak and tries to read the invisible payload.
/// With the vault's `salt` it tries that vault's secret layout as well as the legacy one;
/// without it, only copies made in the legacy layout can be read.
#[wasm_bindgen]
pub fn analyze(rgba: &[u8], width: u32, height: u32, salt: Option<Vec<u8>>) -> Result<ImageAnalysis, JsError> {
    let mut keys = vec![stego::LEGACY_LAYOUT];
    if let Some(s) = salt.as_deref() {
        keys.insert(0, ident::layout_key(s).map_err(js_err)?);
    }
    let a = analyze_image(rgba, width as usize, height as usize, &keys).map_err(js_err)?;
    Ok(ImageAnalysis {
        phash_hex: ident::to_hex(a.phash),
        dhash_hex: ident::to_hex(a.dhash),
        payload_hex: ident::to_hex(a.payload),
        payload_short_id: ident::short_id_from_payload(a.payload),
        payload_confidence: a.payload_confidence,
    })
}
