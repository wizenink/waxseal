//! Perceptual hashes (dHash, pHash) and the shared area-average luma resampler.

use crate::filters::luma;
use core::f32::consts::PI;

/// Exact area-average (box filter) resampling of luminance to `ow × oh`, with fractional
/// pixel coverage. Separable: rows first, then columns. Exactness matters for the DCT
/// payload: integer binning would shift block boundaries by up to a pixel depending on
/// the image size, which is enough to blur mid-frequency coefficients.
pub fn luma_area(px: &[u8], w: usize, h: usize, ow: usize, oh: usize) -> Vec<f32> {
    let xs = box_weights(w, ow);
    let ys = box_weights(h, oh);
    let mut rows = vec![0f32; h * ow];
    for y in 0..h {
        let src = &px[y * w * 4..(y + 1) * w * 4];
        let dst = &mut rows[y * ow..(y + 1) * ow];
        for &(s, o, wt) in &xs {
            dst[o] += wt * luma(src[s * 4], src[s * 4 + 1], src[s * 4 + 2]);
        }
    }
    let mut out = vec![0f32; ow * oh];
    for &(s, o, wt) in &ys {
        let (src, dst) = (&rows[s * ow..(s + 1) * ow], &mut out[o * ow..(o + 1) * ow]);
        for (d, v) in dst.iter_mut().zip(src) {
            *d += wt * v;
        }
    }
    out
}

/// `(source index, output index, weight)` triples for a 1D box filter from `n` to `m`
/// samples. Weights of each output sum to 1; works for both down- and upscaling.
fn box_weights(n: usize, m: usize) -> Vec<(usize, usize, f32)> {
    let scale = n as f64 / m as f64; // source pixels per output pixel
    let mut out = Vec::with_capacity(n + m);
    for o in 0..m {
        let (lo, hi) = (o as f64 * scale, (o + 1) as f64 * scale);
        let mut s = lo.floor() as usize;
        while (s as f64) < hi && s < n {
            let cover = (hi.min(s as f64 + 1.0) - lo.max(s as f64)).max(0.0);
            if cover > 0.0 {
                out.push((s, o, (cover / scale) as f32));
            }
            s += 1;
        }
    }
    out
}

/// dHash: 9×8 thumbnail, one bit per horizontal gradient sign. Cheap, robust to
/// brightness/contrast changes and recompression.
pub fn dhash(px: &[u8], w: usize, h: usize) -> u64 {
    let l = luma_area(px, w, h, 9, 8);
    let mut bits = 0u64;
    for y in 0..8 {
        for x in 0..8 {
            bits = (bits << 1) | (l[y * 9 + x] < l[y * 9 + x + 1]) as u64;
        }
    }
    bits
}

/// Unnormalized DCT-II of `n` samples, first `k_max` coefficients only.
fn dct_1d(input: &[f32], out: &mut [f32], k_max: usize) {
    let n = input.len() as f32;
    for (k, o) in out.iter_mut().enumerate().take(k_max) {
        *o = input.iter().enumerate().map(|(i, v)| v * (PI * (2 * i + 1) as f32 * k as f32 / (2.0 * n)).cos()).sum();
    }
}

/// pHash: 32×32 thumbnail → 2D DCT → the 8×8 lowest AC frequencies (skipping row/col 0)
/// thresholded at their median. Survives resizing, JPEG and mild filtering.
pub fn phash(px: &[u8], w: usize, h: usize) -> u64 {
    const N: usize = 32;
    const K: usize = 9;
    let l = luma_area(px, w, h, N, N);
    // Rows first (only K coefficients are needed), then columns.
    let mut rows = vec![0f32; N * K];
    for y in 0..N {
        dct_1d(&l[y * N..(y + 1) * N], &mut rows[y * K..(y + 1) * K], K);
    }
    let mut coeffs = [0f32; 64];
    let (mut col, mut tmp) = ([0f32; N], [0f32; K]);
    for u in 1..K {
        for y in 0..N {
            col[y] = rows[y * K + u];
        }
        dct_1d(&col, &mut tmp, K);
        for v in 1..K {
            coeffs[(v - 1) * 8 + (u - 1)] = tmp[v];
        }
    }
    let mut sorted = coeffs;
    sorted.sort_by(|a, b| a.total_cmp(b));
    let median = 0.5 * (sorted[31] + sorted[32]);
    coeffs.iter().fold(0u64, |acc, &c| (acc << 1) | (c > median) as u64)
}

pub fn hamming(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(w: usize, h: usize, shift: f32) -> Vec<u8> {
        (0..w * h)
            .flat_map(|i| {
                let (x, y) = ((i % w) as f32 / w as f32, (i / w) as f32 / h as f32);
                let v = 128.0 + 90.0 * ((x * 7.0 + shift).sin() * (y * 5.0).cos());
                [v as u8, (v * 0.8) as u8, (255.0 - v) as u8, 255]
            })
            .collect()
    }

    #[test]
    fn hashes_are_scale_robust_and_discriminative() {
        let a = scene(640, 400, 0.0);
        let a_small = scene(320, 200, 0.0);
        let b = scene(640, 400, 2.0);
        assert!(hamming(phash(&a, 640, 400), phash(&a_small, 320, 200)) <= 4);
        assert!(hamming(dhash(&a, 640, 400), dhash(&a_small, 320, 200)) <= 4);
        assert!(hamming(phash(&a, 640, 400), phash(&b, 640, 400)) >= 12);
    }

    #[test]
    fn upscaling_tiny_image_does_not_panic() {
        let px = vec![128u8; 4 * 4 * 4];
        let _ = phash(&px, 4, 4);
        let _ = dhash(&px, 4, 4);
    }
}
