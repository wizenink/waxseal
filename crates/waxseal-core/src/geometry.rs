//! Seeded, non-periodic watermark geometry: the text field and the micro-line overlay.
//!
//! Nothing here tiles. Every row has its own spacing, every repetition its own angle,
//! scale, tracking, baseline curvature and offset, and every glyph its own rotation and
//! control-point jitter. A model can't learn "the watermark" from one region and
//! subtract it elsewhere, because no two regions carry the same pattern.

use crate::font::{self, ADVANCE, CAP};
use crate::raster::Mask;
use crate::rng::{value_noise, Rng};
use core::f32::consts::{PI, TAU};

/// Normalized rectangle `[x, y, w, h]`, all in 0..1 of the image size.
pub type NormRect = [f32; 4];

struct Repetition {
    origin: (f32, f32),
    angle: f32,
    /// Pixels per glyph unit.
    k: f32,
    tracking: f32,
    half_w: f32,
    bend_amp: f32,
    bend_freq: f32,
    bend_phase: f32,
    len: f32,
}

/// Rasterizes the repeated `text` across the whole image into `mask`.
pub fn text_field(mask: &mut Mask, text: &str, cap_px: f32, rng: &mut Rng) {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return;
    }
    let (w, h) = (mask.w as f32, mask.h as f32);
    let (cx, cy) = (w * 0.5, h * 0.5);
    let half_diag = 0.5 * (w * w + h * h).sqrt();
    let n = chars.len() as f32;

    // One dominant direction per export, with sign and magnitude from the seed.
    let sign = if rng.unit() < 0.5 { -1.0 } else { 1.0 };
    let base_angle = sign * rng.range(18.0, 36.0).to_radians();
    let (ca, sa) = (base_angle.cos(), base_angle.sin());

    // Walk rows in the rotated frame (u along text, v across) covering the whole image.
    let mut v = -half_diag - cap_px * 2.0;
    let mut rep_index: u64 = 0;
    while v < half_diag + cap_px * 2.0 {
        let row_gap = cap_px * rng.range(2.6, 3.6);
        let mut u = -half_diag - rng.range(0.0, n * cap_px * 0.75);
        while u < half_diag {
            let mut r = rng.fork(rep_index);
            rep_index += 1;

            let scale = r.range(0.82, 1.18);
            let k = cap_px * scale / CAP;
            let tracking = r.range(1.8, 5.0);
            let len = (n * (ADVANCE + tracking) - tracking) * k;
            let uc = u + len * 0.5;
            let vc = v + r.signed() * 0.18 * row_gap;
            let origin = (cx + uc * ca - vc * sa, cy + uc * sa + vc * ca);
            let rep = Repetition {
                origin,
                angle: base_angle + r.signed() * 4f32.to_radians(),
                k,
                tracking,
                half_w: 0.5 * (cap_px * 0.10).max(1.4) * r.range(0.85, 1.2),
                bend_amp: r.range(0.0, 0.35) * cap_px,
                bend_freq: r.range(0.4, 1.5),
                bend_phase: r.range(0.0, TAU),
                len,
            };

            // Cull repetitions whose bounding circle misses the image.
            let radius = len * 0.5 + cap_px * 2.0;
            let nx = origin.0.clamp(0.0, w);
            let ny = origin.1.clamp(0.0, h);
            if (origin.0 - nx).powi(2) + (origin.1 - ny).powi(2) <= radius * radius {
                draw_repetition(mask, &chars, &rep, &mut r);
            }
            u += len + cap_px * rng.range(1.2, 3.6);
        }
        v += row_gap;
    }
}

fn draw_repetition(mask: &mut Mask, chars: &[char], rep: &Repetition, r: &mut Rng) {
    let (c, s) = (rep.angle.cos(), rep.angle.sin());
    let (gcx, gcy) = (ADVANCE * 0.5, CAP * 0.5);
    let jitter = 0.3;
    let mut pen = -rep.len * 0.5;
    let mut pts: Vec<(f32, f32)> = Vec::with_capacity(16);

    for &ch in chars {
        let (strokes, mark) = font::glyph(ch);
        let rot = r.signed() * 4f32.to_radians();
        let (rc, rs) = (rot.cos(), rot.sin());
        let lift = r.signed() * 0.7;
        let glyph_scale = 1.0 + r.signed() * 0.06;

        for stroke in strokes.iter().chain(mark.into_iter().flatten()) {
            pts.clear();
            for &(gx, gy) in stroke.iter() {
                let gx = gx as f32 + r.signed() * jitter;
                let gy = gy as f32 + r.signed() * jitter;
                // Per-glyph rotation and scale around the glyph center.
                let (lx, ly) = ((gx - gcx) * glyph_scale, (gy - gcy) * glyph_scale);
                let (rx, ry) = (lx * rc - ly * rs + gcx, lx * rs + ly * rc + gcy);
                let lu = pen + rx * rep.k;
                let along = (lu + rep.len * 0.5) / rep.len.max(1.0);
                let bend = rep.bend_amp * (TAU * rep.bend_freq * along + rep.bend_phase).sin();
                // Glyph y is up; image y is down. Center the line vertically on the origin.
                let lv = -((ry + lift) * rep.k - gcy * rep.k) + bend;
                pts.push((rep.origin.0 + lu * c - lv * s, rep.origin.1 + lu * s + lv * c));
            }
            mask.polyline(&pts, rep.half_w);
        }
        pen += (ADVANCE + rep.tracking) * rep.k;
    }
}

/// One non-periodic wavy hairline: two incommensurate sinusoids under a noisy envelope.
fn wavy_line(mask: &mut Mask, center: (f32, f32), angle: f32, length: f32, md: f32, r: &mut Rng) {
    let amp1 = md * r.range(0.004, 0.014);
    let lam1 = md * r.range(0.05, 0.16);
    let amp2 = md * r.range(0.002, 0.008);
    let lam2 = lam1 * r.range(0.27, 0.41);
    let (ph1, ph2) = (r.range(0.0, TAU), r.range(0.0, TAU));
    let env_seed = r.next_u64();
    let half_w = r.range(0.3, 0.7);
    let (c, s) = (angle.cos(), angle.sin());

    if !(length.is_finite() && center.0.is_finite() && center.1.is_finite()) {
        return;
    }
    // Bounded by the caller (lengths are a few image diagonals); the cap only guards misuse.
    let steps = (length / 1.5).ceil().clamp(2.0, 200_000.0) as usize;
    let pts: Vec<(f32, f32)> = (0..=steps)
        .map(|i| {
            let t = -length * 0.5 + length * i as f32 / steps as f32;
            let env = 0.5 + value_noise(t / lam1 * 0.5, 0.0, env_seed);
            let off = env * (amp1 * (TAU * t / lam1 + ph1).sin() + amp2 * (TAU * t / lam2 + ph2).sin());
            (center.0 + t * c - off * s, center.1 + t * s + off * c)
        })
        .collect();
    mask.polyline(&pts, half_w);
}

/// Disruptive micro-lines: dense over anchor regions (face, text edges, MRZ), sparse
/// elsewhere so the pattern doesn't give away where the anchors are.
pub fn micro_lines(mask: &mut Mask, anchors: &[NormRect], density: f32, rng: &mut Rng) {
    let (w, h) = (mask.w as f32, mask.h as f32);
    let md = w.min(h);
    let per_anchor = 3 + (density * 4.0) as usize;

    for (ai, a) in anchors.iter().enumerate() {
        let mut r = rng.fork(0xA11C_0000 + ai as u64);
        let (ax, ay, aw, ah) = (a[0] * w, a[1] * h, a[2] * w, a[3] * h);
        let diag = (aw * aw + ah * ah).sqrt();
        for _ in 0..per_anchor {
            let center = (ax + r.unit() * aw, ay + r.unit() * ah);
            let angle = r.range(0.0, PI);
            let length = diag * r.range(1.1, 1.8);
            wavy_line(mask, center, angle, length, md, &mut r);
        }
    }

    let mut r = rng.fork(0x610B_A100);
    let global = 3 + (density * 4.0) as usize;
    let span = (w * w + h * h).sqrt() * 1.2;
    for _ in 0..global {
        let center = (r.unit() * w, r.unit() * h);
        let angle = r.range(0.0, PI);
        wavy_line(mask, center, angle, span, md, &mut r);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render(seed: u64) -> Mask {
        let mut m = Mask::new(400, 252);
        text_field(&mut m, "ACME | 2026-12-17 | 7K3M-9QXA", 14.0, &mut Rng::new(seed));
        m
    }

    #[test]
    fn text_field_is_deterministic_and_seed_dependent() {
        let (a, b, c) = (render(1), render(1), render(2));
        assert_eq!(a.data, b.data);
        assert_ne!(a.data, c.data);
        let covered = a.data.iter().filter(|&&v| v > 0.5).count() as f32 / a.data.len() as f32;
        assert!(covered > 0.03 && covered < 0.5, "coverage {covered}");
    }

    #[test]
    fn micro_lines_hit_anchor() {
        let mut m = Mask::new(300, 200);
        micro_lines(&mut m, &[[0.1, 0.1, 0.2, 0.3]], 0.5, &mut Rng::new(9));
        let inside: f32 = (20..80).flat_map(|y| (30..90).map(move |x| (x, y))).map(|(x, y)| m.data[y * 300 + x]).sum();
        assert!(inside > 10.0);
    }
}
