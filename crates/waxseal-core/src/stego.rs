//! Invisible 64-bit payload in mid-frequency 8×8 DCT coefficients.
//!
//! The image is viewed at a fixed *canonical* resolution (256×160 luma, 32×20 = 640 blocks)
//! regardless of its pixel size. Embedding works on that view and the correction is
//! upsampled back to full resolution, so a copy that was resized (or re-encoded at a
//! different size) maps onto the same blocks again. Each block carries one bit through
//! the sign of `D[2][3] − D[3][2]` (Koch–Zhao coefficient-pair relation); each payload bit
//! is spread over 10 blocks chosen by a layout key, with a per-block sign flip so bit-0 and
//! bit-1 blocks look statistically identical. Extraction is a soft majority vote.
//!
//! The layout key is secret per vault (see `ident::layout_key`): without it an attacker
//! can't tell which blocks carry which bit, so the mark can't be stripped or transplanted
//! from another copy surgically, only by degrading the whole image. [`LEGACY_LAYOUT`] is
//! the public layout of earlier versions, still used for copies made without a vault.
//!
//! Survives: JPEG recompression, resizing, mild brightness/contrast changes.
//! Does not survive: cropping, rotation, perspective change (re-photographing a screen).

use crate::hash::luma_area;
use crate::rng::{hash2_unit, Rng};

pub const CW: usize = 256;
pub const CH: usize = 160;
const B: usize = 8;
const BX: usize = CW / B;
const NBLOCKS: usize = BX * (CH / B);
/// Public layout key ("WAXSEAL1") of earlier versions. Layout keys are never per export:
/// extraction must work without knowing which export it is looking at.
pub const LEGACY_LAYOUT: u64 = 0x5741_5853_4541_4C31;
const C1: (usize, usize) = (2, 3);
const C2: (usize, usize) = (3, 2);
const PASSES: usize = 4;
/// Per-block vote clamp at extraction, equal to the default embedding margin: a block
/// carrying the mark votes about this much, so a high-contrast block that resisted
/// embedding can't outweigh several clean copies of its bit. Benchmarked on DNI
/// specimens (tests/stego_bench.rs): 24 → 8 cut bit errors 3–4× after downscale + JPEG.
const VOTE_CLIP: f32 = 8.0;

struct Layout {
    bit: [u8; NBLOCKS],
    flip: [bool; NBLOCKS],
}

fn layout(key: u64) -> Layout {
    let mut rng = Rng::new(key);
    let mut order: Vec<usize> = (0..NBLOCKS).collect();
    for i in (1..NBLOCKS).rev() {
        order.swap(i, rng.below(i + 1));
    }
    let mut l = Layout { bit: [0; NBLOCKS], flip: [false; NBLOCKS] };
    for (k, &blk) in order.iter().enumerate() {
        l.bit[blk] = (k % 64) as u8;
        l.flip[blk] = rng.unit() < 0.5;
    }
    l
}

/// Orthonormal 8-point DCT basis: `basis[k][x] = a(k) · cos((2x+1)kπ/16)`.
fn basis() -> [[f32; B]; B] {
    let mut t = [[0f32; B]; B];
    for (k, row) in t.iter_mut().enumerate() {
        let a = if k == 0 { (1.0f32 / 8.0).sqrt() } else { (2.0f32 / 8.0).sqrt() };
        for (x, v) in row.iter_mut().enumerate() {
            *v = a * (core::f32::consts::PI * (2 * x + 1) as f32 * k as f32 / 16.0).cos();
        }
    }
    t
}

/// `c1 − c2` for block `blk` of a canonical luma plane.
fn pair_diff(plane: &[f32], blk: usize, t: &[[f32; B]; B]) -> f32 {
    let (ox, oy) = ((blk % BX) * B, (blk / BX) * B);
    let mut d = 0.0;
    for y in 0..B {
        for x in 0..B {
            let w = t[C1.0][y] * t[C1.1][x] - t[C2.0][y] * t[C2.1][x];
            d += plane[(oy + y) * CW + ox + x] * w;
        }
    }
    d
}

#[inline]
fn bit_of(payload: u64, index: u8) -> bool {
    (payload >> (63 - index)) & 1 == 1
}

/// Adds a canonical-resolution delta plane to the full-resolution image (bilinear
/// upsampling, hash dither so sub-level corrections aren't rounded away).
fn apply_delta(px: &mut [u8], w: usize, h: usize, delta: &[f32], pass: u32) {
    let (sx, sy) = (CW as f32 / w as f32, CH as f32 / h as f32);
    for y in 0..h {
        let fy = ((y as f32 + 0.5) * sy - 0.5).clamp(0.0, (CH - 1) as f32);
        let (y0, ty) = (fy as usize, fy.fract());
        let y1 = (y0 + 1).min(CH - 1);
        for x in 0..w {
            let fx = ((x as f32 + 0.5) * sx - 0.5).clamp(0.0, (CW - 1) as f32);
            let (x0, tx) = (fx as usize, fx.fract());
            let x1 = (x0 + 1).min(CW - 1);
            let top = delta[y0 * CW + x0] * (1.0 - tx) + delta[y0 * CW + x1] * tx;
            let bot = delta[y1 * CW + x0] * (1.0 - tx) + delta[y1 * CW + x1] * tx;
            let d = top * (1.0 - ty) + bot * ty;
            if d.abs() < 0.02 {
                continue;
            }
            // Fresh dither per pass, so rounding bias doesn't pile up on the same pixels.
            let dither = hash2_unit(x as i32, y as i32, 0xD17E + pass as u64) - 0.5;
            let o = (y * w + x) * 4;
            for c in 0..3 {
                px[o + c] = (px[o + c] as f32 + d + dither).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// Embeds `payload`. `strength` is the target coefficient margin (≈8–16 is subtle).
pub fn embed(px: &mut [u8], w: usize, h: usize, payload: u64, layout_key: u64, strength: f32) {
    let (l, t) = (layout(layout_key), basis());
    for pass in 0..PASSES {
        let plane = luma_area(px, w, h, CW, CH);
        let mut delta = vec![0f32; CW * CH];
        let mut pending = false;
        for blk in 0..NBLOCKS {
            let s = if bit_of(payload, l.bit[blk]) ^ l.flip[blk] { 1.0 } else { -1.0 };
            let margin = s * pair_diff(&plane, blk, &t);
            if margin >= strength {
                continue;
            }
            // Push c1 and c2 apart symmetrically. The basis is orthonormal, so the pixel
            // change is the same linear combination of the two basis images. Each pass
            // moves at most 2×strength, so a block fighting strong texture changes
            // gradually (and is masked by that texture) instead of in one visible jump.
            let e = s * (strength - margin).min(2.0 * strength) * 0.5;
            let (ox, oy) = ((blk % BX) * B, (blk / BX) * B);
            for y in 0..B {
                for x in 0..B {
                    delta[(oy + y) * CW + ox + x] += e * (t[C1.0][y] * t[C1.1][x] - t[C2.0][y] * t[C2.1][x]);
                }
            }
            pending = true;
        }
        if !pending {
            break;
        }
        apply_delta(px, w, h, &delta, pass as u32);
    }
}

pub struct Extracted {
    pub payload: u64,
    /// 0 ≈ indistinguishable from an unmarked image, 1 = every copy of every bit agreed.
    pub confidence: f32,
}

/// Reads the payload under each candidate layout and keeps the most confident reading.
pub fn extract(px: &[u8], w: usize, h: usize, layout_keys: &[u64]) -> Extracted {
    let (plane, t) = (luma_area(px, w, h, CW, CH), basis());
    layout_keys
        .iter()
        .map(|&k| extract_plane(&plane, &t, k, VOTE_CLIP))
        .max_by(|a, b| a.confidence.total_cmp(&b.confidence))
        .unwrap_or(Extracted { payload: 0, confidence: 0.0 })
}

#[doc(hidden)]
pub fn extract_with_clip(px: &[u8], w: usize, h: usize, layout_key: u64, clip: f32) -> Extracted {
    extract_plane(&luma_area(px, w, h, CW, CH), &basis(), layout_key, clip)
}

fn extract_plane(plane: &[f32], t: &[[f32; B]; B], layout_key: u64, clip: f32) -> Extracted {
    let l = layout(layout_key);
    let mut votes = [0f32; 64];
    let mut signs = [0i8; NBLOCKS];
    for blk in 0..NBLOCKS {
        let d = pair_diff(plane, blk, t);
        let v = if l.flip[blk] { -d } else { d };
        votes[l.bit[blk] as usize] += v.clamp(-clip, clip);
        signs[blk] = if v > 0.0 { 1 } else { -1 };
    }
    let payload = votes.iter().fold(0u64, |acc, &v| (acc << 1) | (v > 0.0) as u64);

    // Fraction of blocks agreeing with their bit's verdict. Random data averages ≈0.62
    // (majority of 10 coin flips); a clean mark gives 1.0.
    let agree = (0..NBLOCKS).filter(|&b| (signs[b] > 0) == (votes[l.bit[b] as usize] > 0.0)).count();
    let ratio = agree as f32 / NBLOCKS as f32;
    Extracted { payload, confidence: ((ratio - 0.62) / 0.38).clamp(0.0, 1.0) }
}
