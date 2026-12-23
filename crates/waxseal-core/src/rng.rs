//! Deterministic PRNG and procedural noise.
//!
//! Everything here is a pure function of its inputs: same seed, same numbers, on every
//! browser and on native (WASM floats are IEEE-754 and the transcendental functions come
//! from a fixed software libm), which is what makes an export reproducible from its seed.

/// SplitMix64 finalizer: a strong 64-bit mixer.
#[inline]
pub fn mix64(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

const GOLDEN: u64 = 0x9E37_79B9_7F4A_7C15;
const INV_2_24: f32 = 1.0 / 16_777_216.0;

/// SplitMix64 generator.
#[derive(Clone)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self { state: mix64(seed ^ GOLDEN) }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(GOLDEN);
        mix64(self.state)
    }

    /// Uniform in [0, 1).
    #[inline]
    pub fn unit(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 * INV_2_24
    }

    /// Uniform in [lo, hi).
    #[inline]
    pub fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.unit()
    }

    /// Uniform in [-1, 1).
    #[inline]
    pub fn signed(&mut self) -> f32 {
        self.unit() * 2.0 - 1.0
    }

    /// Uniform integer in [0, n).
    #[inline]
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n.max(1) as u64) as usize
    }

    /// An independent child stream. Forking per element keeps sequences stable even when
    /// the consumer draws a variable amount of numbers per element.
    pub fn fork(&mut self, tag: u64) -> Rng {
        Rng::new(self.next_u64() ^ mix64(tag))
    }
}

/// Hash of an integer lattice point.
#[inline]
pub fn hash2(x: i32, y: i32, seed: u64) -> u64 {
    let hx = (x as u32 as u64).wrapping_mul(0x8CB9_2BA7_2F3D_8DD7);
    let hy = (y as u32 as u64).wrapping_mul(0xD6E8_FEB8_6659_FD93).rotate_left(32);
    mix64(seed ^ hx ^ hy)
}

/// Lattice hash in [0, 1).
#[inline]
pub fn hash2_unit(x: i32, y: i32, seed: u64) -> f32 {
    (hash2(x, y, seed) >> 40) as f32 * INV_2_24
}

#[inline]
fn smooth(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
pub fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    smooth(((x - e0) / (e1 - e0)).clamp(0.0, 1.0))
}

/// 2D value noise in [0, 1].
pub fn value_noise(x: f32, y: f32, seed: u64) -> f32 {
    let (xf, yf) = (x.floor(), y.floor());
    let (xi, yi) = (xf as i32, yf as i32);
    let (tx, ty) = (smooth(x - xf), smooth(y - yf));
    let a = hash2_unit(xi, yi, seed);
    let b = hash2_unit(xi.wrapping_add(1), yi, seed);
    let c = hash2_unit(xi, yi.wrapping_add(1), seed);
    let d = hash2_unit(xi.wrapping_add(1), yi.wrapping_add(1), seed);
    lerp(lerp(a, b, tx), lerp(c, d, tx), ty)
}

/// Fractal (multi-octave) value noise in [0, 1].
pub fn fbm(x: f32, y: f32, seed: u64, octaves: u32) -> f32 {
    let (mut sum, mut norm, mut amp, mut freq) = (0.0, 0.0, 0.5, 1.0);
    for o in 0..octaves {
        let s = seed.wrapping_add((o as u64 + 1).wrapping_mul(0x51_7CC1_B727_220A));
        sum += amp * value_noise(x * freq, y * freq, s);
        norm += amp;
        amp *= 0.5;
        // Non-integer lacunarity so octaves never line up into a visible grid.
        freq *= 2.03;
    }
    sum / norm
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rng_is_deterministic_and_in_range() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..1000 {
            let (x, y) = (a.unit(), b.unit());
            assert_eq!(x.to_bits(), y.to_bits());
            assert!((0.0..1.0).contains(&x));
        }
        assert_ne!(Rng::new(1).next_u64(), Rng::new(2).next_u64());
    }

    #[test]
    fn noise_in_unit_range() {
        for i in 0..500 {
            let v = fbm(i as f32 * 0.37, i as f32 * -0.21, 7, 3);
            assert!((0.0..=1.0).contains(&v));
        }
    }
}
