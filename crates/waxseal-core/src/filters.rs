//! Pixel operations on the RGBA buffer: grayscale, redaction, non-uniform blending, grain.

use crate::geometry::NormRect;
use crate::raster::Mask;
use crate::rng::{fbm, hash2_unit, smoothstep, value_noise, Rng};

#[inline]
pub fn luma(r: u8, g: u8, b: u8) -> f32 {
    0.299 * r as f32 + 0.587 * g as f32 + 0.114 * b as f32
}

#[inline]
fn to_u8(v: f32) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

/// Desaturates in place. With `normalize`, stretches luminance so the 0.5th..99.5th
/// percentiles span the full range (evens out dim or washed-out phone photos).
pub fn grayscale(px: &mut [u8], normalize: bool) {
    let mut hist = [0u32; 256];
    for p in px.chunks_exact_mut(4) {
        let l = to_u8(luma(p[0], p[1], p[2]));
        hist[l as usize] += 1;
        p[0] = l;
        p[1] = l;
        p[2] = l;
    }
    if !normalize {
        return;
    }
    let total: u32 = hist.iter().sum();
    let cut = (total as f32 * 0.005) as u32;
    let percentile = |from_top: bool| -> usize {
        let mut acc = 0;
        for i in 0..256 {
            let bin = if from_top { 255 - i } else { i };
            acc += hist[bin];
            if acc > cut {
                return bin;
            }
        }
        if from_top {
            255
        } else {
            0
        }
    };
    let (lo, hi) = (percentile(false), percentile(true));
    if hi <= lo + 16 {
        return; // Near-uniform image: stretching would only amplify noise.
    }
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        *v = to_u8((i as f32 - lo as f32) * 255.0 / (hi - lo) as f32);
    }
    for p in px.chunks_exact_mut(4) {
        let l = lut[p[0] as usize];
        p[0] = l;
        p[1] = l;
        p[2] = l;
    }
}

/// Normalizes a rect: finite, corners ordered (a negative width or height covers the area
/// to the left or above), clipped to the unit square. `None` if non-finite or empty.
pub fn sanitize_rect(r: &NormRect) -> Option<NormRect> {
    if !r.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (xa, xb) = (r[0].clamp(0.0, 1.0), (r[0] + r[2]).clamp(0.0, 1.0));
    let (ya, yb) = (r[1].clamp(0.0, 1.0), (r[1] + r[3]).clamp(0.0, 1.0));
    let (x0, x1, y0, y1) = (xa.min(xb), xa.max(xb), ya.min(yb), ya.max(yb));
    (x1 > x0 && y1 > y0).then_some([x0, y0, x1 - x0, y1 - y0])
}

/// Converts a normalized rect to clamped pixel bounds `[x0, y0, x1, y1)`, with
/// `x0 <= x1` and `y0 <= y1` for any input (NaN maps to 0).
pub fn rect_px(r: &NormRect, w: usize, h: usize) -> (usize, usize, usize, usize) {
    let fx = |v: f32| ((v * w as f32).round().max(0.0) as usize).min(w);
    let fy = |v: f32| ((v * h as f32).round().max(0.0) as usize).min(h);
    let (xa, xb) = (fx(r[0]), fx(r[0] + r[2]));
    let (ya, yb) = (fy(r[1]), fy(r[1] + r[3]));
    (xa.min(xb), ya.min(yb), xa.max(xb), ya.max(yb))
}

/// Opaque redaction. Overwrites pixels, so the original content is gone from the buffer.
pub fn redact(px: &mut [u8], w: usize, h: usize, rects: &[NormRect], rgb: [u8; 3]) {
    for r in rects {
        let (x0, y0, x1, y1) = rect_px(r, w, h);
        for y in y0..y1 {
            for p in px[(y * w + x0) * 4..(y * w + x1) * 4].chunks_exact_mut(4) {
                p[..3].copy_from_slice(&rgb);
                p[3] = 255;
            }
        }
    }
}

pub struct BlendParams {
    pub text_alpha: f32,
    pub line_alpha: f32,
    /// Per-channel modulation (off for grayscale output so it stays neutral).
    pub chroma: bool,
}

/// Composites the text and line masks with spatially varying opacity.
///
/// Opacity is never constant: it is `mask × fbm × two oblique sinusoidal gradients`, the
/// ink tone adapts to the local luminance (dark ink on light areas, light ink on dark
/// ones) and, in colour mode, each channel gets its own slow modulation. Inverting a
/// blend like this needs the per-pixel, per-channel alpha, which isn't recoverable from
/// the output alone, unlike a flat `alpha = 0.3` that a network learns in a few epochs.
pub fn blend_marks(px: &mut [u8], w: usize, h: usize, text: &Mask, lines: &Mask, p: &BlendParams, rng: &mut Rng) {
    let seed = rng.next_u64();
    let feature = (w.min(h) as f32 * 0.09).max(8.0);
    let inv_f = 1.0 / feature;
    let (f1x, f1y, ph1) = (rng.range(0.5, 1.4), rng.range(-0.9, 0.9), rng.range(0.0, 6.3));
    let (f2x, f2y, ph2) = (rng.range(-0.9, 0.9), rng.range(0.5, 1.4), rng.range(0.0, 6.3));
    let chan_seeds = [rng.next_u64(), rng.next_u64(), rng.next_u64()];

    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let (mt, ml) = (text.data[i], lines.data[i]);
            if mt < 1e-3 && ml < 1e-3 {
                continue;
            }
            let (nx, ny) = (x as f32 * inv_f, y as f32 * inv_f);
            let n = fbm(nx, ny, seed, 3);
            let wave = 0.5 + 0.25 * ((f1x * nx + f1y * ny + ph1).sin() + (f2x * nx + f2y * ny + ph2).sin());
            let opacity = 0.3 + 0.7 * (0.6 * n + 0.4 * wave);
            let a_text = mt * p.text_alpha * opacity;
            let a_line = ml * p.line_alpha * (0.55 + 0.45 * value_noise(nx * 2.5, ny * 2.5, seed ^ 0x11));
            let a = 1.0 - (1.0 - a_text) * (1.0 - a_line);

            let o = i * 4;
            let l = luma(px[o], px[o + 1], px[o + 2]) / 255.0;
            let dark = 0.10 + 0.10 * (n - 0.5);
            let light = 0.94 + 0.05 * (n - 0.5);
            let ink = light + (dark - light) * smoothstep(0.28, 0.62, l);

            for c in 0..3 {
                let (ac, ink_c) = if p.chroma {
                    let m = value_noise(nx * 1.7, ny * 1.7, chan_seeds[c]) - 0.5;
                    ((a * (1.0 + 0.25 * m)).clamp(0.0, 1.0), ink + 0.08 * m)
                } else {
                    (a, ink)
                };
                let v = px[o + c] as f32;
                px[o + c] = to_u8(v + (ink_c * 255.0 - v) * ac);
            }
        }
    }
}

/// High-frequency grain, strongest on and around the marks (`proximity` in 0..1) so
/// inpainting can't smooth the strokes into the background without leaving a seam.
pub fn grain(px: &mut [u8], w: usize, h: usize, proximity: &Mask, amount: f32, chroma: bool, rng: &mut Rng) {
    let seed = rng.next_u64();
    let amp = amount * 255.0;
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let weight = 0.15 + 0.85 * proximity.data[i].min(1.0);
            let (xi, yi) = (x as i32, y as i32);
            // Triangular distribution: sum of two uniforms, centred on 0.
            let n = hash2_unit(xi, yi, seed) + hash2_unit(xi, yi, seed ^ 0xA5A5) - 1.0;
            let d = n * amp * weight;
            let o = i * 4;
            for c in 0..3 {
                let dc =
                    if chroma { d + (hash2_unit(xi, yi, seed + c as u64 + 1) - 0.5) * amp * 0.3 * weight } else { d };
                px[o + c] = to_u8(px[o + c] as f32 + dc);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redaction_overwrites_region_only() {
        let (w, h) = (10, 10);
        let mut px = vec![200u8; w * h * 4];
        redact(&mut px, w, h, &[[0.2, 0.2, 0.3, 0.3]], [1, 2, 3]);
        assert_eq!(&px[(3 * w + 3) * 4..(3 * w + 3) * 4 + 3], &[1, 2, 3]);
        assert_eq!(px[0], 200);
        assert_eq!(px[(9 * w + 9) * 4], 200);
    }

    #[test]
    fn grayscale_is_neutral() {
        let mut px: Vec<u8> = (0..64u32).flat_map(|i| [(i * 3) as u8, (i * 2) as u8, i as u8, 255]).collect();
        grayscale(&mut px, true);
        assert!(px.chunks_exact(4).all(|p| p[0] == p[1] && p[1] == p[2]));
        assert_eq!(px.chunks_exact(4).map(|p| p[0]).max(), Some(255));
    }
}
