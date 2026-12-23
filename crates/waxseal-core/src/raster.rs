//! Anti-aliased coverage masks: thick line segments and separable box blur.

#[derive(Clone)]
pub struct Mask {
    pub w: usize,
    pub h: usize,
    pub data: Vec<f32>,
}

impl Mask {
    pub fn new(w: usize, h: usize) -> Self {
        Self { w, h, data: vec![0.0; w * h] }
    }

    /// Rasterizes a segment with round caps. Coverage is composed with `max`, so
    /// overlapping strokes do not darken at joints.
    pub fn segment(&mut self, a: (f32, f32), b: (f32, f32), half_w: f32) {
        if !(a.0.is_finite() && a.1.is_finite() && b.0.is_finite() && b.1.is_finite()) {
            return;
        }
        let pad = half_w + 1.0;
        let x0 = (a.0.min(b.0) - pad).floor().max(0.0) as i64;
        let y0 = (a.1.min(b.1) - pad).floor().max(0.0) as i64;
        let x1 = ((a.0.max(b.0) + pad).ceil() as i64).min(self.w as i64 - 1);
        let y1 = ((a.1.max(b.1) + pad).ceil() as i64).min(self.h as i64 - 1);
        if x0 > x1 || y0 > y1 {
            return;
        }
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len2 = dx * dx + dy * dy;
        let inv_len2 = if len2 > 1e-6 { 1.0 / len2 } else { 0.0 };
        for y in y0 as usize..=y1 as usize {
            let py = y as f32 + 0.5;
            let row = y * self.w;
            for x in x0 as usize..=x1 as usize {
                let px = x as f32 + 0.5;
                let t = (((px - a.0) * dx + (py - a.1) * dy) * inv_len2).clamp(0.0, 1.0);
                let (ex, ey) = (px - (a.0 + t * dx), py - (a.1 + t * dy));
                let cov = (half_w + 0.5 - (ex * ex + ey * ey).sqrt()).clamp(0.0, 1.0);
                let cell = &mut self.data[row + x];
                if cov > *cell {
                    *cell = cov;
                }
            }
        }
    }

    pub fn polyline(&mut self, pts: &[(f32, f32)], half_w: f32) {
        match pts {
            [] => {}
            [p] => self.segment(*p, *p, half_w),
            _ => pts.windows(2).for_each(|s| self.segment(s[0], s[1], half_w)),
        }
    }

    /// Separable box blur with clamped edges, in place, O(w·h) regardless of radius.
    /// Needs one scratch plane: the pipeline's peak memory is set by how many planes
    /// are alive at once, so the blur must not hold a second output plane.
    pub fn box_blur(&mut self, r: usize) {
        if r == 0 {
            return;
        }
        let mut tmp = vec![0.0; self.data.len()];
        blur_pass(&self.data, &mut tmp, self.w, self.h, 1, self.w, r);
        blur_pass(&tmp, &mut self.data, self.h, self.w, self.w, 1, r);
    }
}

/// Blurs `lanes` independent 1D signals of `len` samples. Sample `i` of lane `k` lives at
/// `k * lane_stride + i * step`.
fn blur_pass(src: &[f32], dst: &mut [f32], len: usize, lanes: usize, step: usize, lane_stride: usize, r: usize) {
    let norm = 1.0 / (2 * r + 1) as f32;
    let last = len as isize - 1;
    for k in 0..lanes {
        let base = k * lane_stride;
        let at = |i: isize| src[base + i.clamp(0, last) as usize * step];
        let mut acc: f32 = (-(r as isize)..=r as isize).map(at).sum();
        for i in 0..len {
            dst[base + i * step] = acc * norm;
            let ii = i as isize;
            acc += at(ii + r as isize + 1) - at(ii - r as isize);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_covers_its_path() {
        let mut m = Mask::new(32, 32);
        m.segment((2.0, 16.0), (30.0, 16.0), 1.5);
        assert!(m.data[16 * 32 + 16] > 0.99);
        assert_eq!(m.data[2 * 32 + 16], 0.0);
    }

    #[test]
    fn offscreen_segment_is_noop() {
        let mut m = Mask::new(8, 8);
        m.segment((-50.0, -50.0), (-40.0, -45.0), 2.0);
        m.segment((100.0, 3.0), (120.0, 3.0), 2.0);
        assert!(m.data.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn blur_preserves_mass_on_flat_field() {
        let mut m = Mask::new(20, 10);
        m.data.iter_mut().for_each(|v| *v = 0.5);
        m.box_blur(3);
        assert!(m.data.iter().all(|&v| (v - 0.5).abs() < 1e-5));
    }
}
