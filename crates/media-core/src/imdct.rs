//! Inverse transform that turns 256 frequency values into sound, as AC-3 (ATSC A/52) defines it.

use std::f64::consts::PI;

/// Values per block. Each block spans twice as many samples and overlaps its neighbour by half.
pub const BLOCK: usize = 256;

#[derive(Clone, Copy, Default)]
struct Complex {
    re: f32,
    im: f32,
}

impl Complex {
    fn turn(angle: f64) -> Self {
        Self { re: angle.cos() as f32, im: angle.sin() as f32 }
    }

    fn times(self, other: Self) -> Self {
        Self { re: self.re * other.re - self.im * other.im, im: self.re * other.im + self.im * other.re }
    }
}

/// DCT-IV: `out[n] = Σ in[k] · cos(π/size · (n + ½)(k + ½))`, through an FFT of half the size.
struct Dct4 {
    size: usize,
    before: Vec<Complex>,
    after: Vec<Complex>,
    roots: Vec<Complex>,
    scratch: Vec<Complex>,
}

impl Dct4 {
    fn new(size: usize) -> Self {
        let half = size / 2;
        let step = -PI / size as f64;
        Self {
            size,
            before: (0..half).map(|n| Complex::turn(step * (n as f64 + 0.25))).collect(),
            after: (0..half).map(|k| Complex::turn(step * k as f64)).collect(),
            roots: (0..half / 2).map(|n| Complex::turn(-2.0 * PI * n as f64 / half as f64)).collect(),
            scratch: vec![Complex::default(); half],
        }
    }

    /// Reads every `stride`-th value of `input`, starting at `first`.
    fn run(&mut self, input: &[f32], first: usize, stride: usize, out: &mut [f32]) {
        let half = self.size / 2;
        let shift = usize::BITS - half.trailing_zeros();
        for n in 0..half {
            let value = Complex { re: input[first + stride * 2 * n], im: input[first + stride * (self.size - 1 - 2 * n)] };
            self.scratch[n.reverse_bits() >> shift] = value.times(self.before[n]);
        }
        let mut span = 1;
        while span < half {
            let step = half / (2 * span);
            for group in self.scratch.chunks_exact_mut(2 * span) {
                let (low, high) = group.split_at_mut(span);
                for (n, (a, b)) in low.iter_mut().zip(high).enumerate() {
                    let turned = b.times(self.roots[n * step]);
                    *b = Complex { re: a.re - turned.re, im: a.im - turned.im };
                    *a = Complex { re: a.re + turned.re, im: a.im + turned.im };
                }
            }
            span *= 2;
        }
        for k in 0..half {
            let value = self.scratch[k].times(self.after[k]);
            out[2 * k] = value.re;
            out[self.size - 1 - 2 * k] = -value.im;
        }
    }
}

pub struct Imdct {
    long: Dct4,
    short: Dct4,
    /// Rising half; the falling half is its mirror image.
    window: [f32; BLOCK],
    values: [f32; BLOCK],
}

impl Default for Imdct {
    fn default() -> Self {
        Self::new()
    }
}

impl Imdct {
    pub fn new() -> Self {
        Self { long: Dct4::new(BLOCK), short: Dct4::new(BLOCK / 2), window: kaiser_bessel_window(), values: [0.0; BLOCK] }
    }

    /// Writes the next 256 samples to `out` and keeps the overlapping half in `tail` for the next call.
    /// `split` blocks hold two short transforms, which keep sudden sounds from smearing.
    pub fn run(&mut self, spectrum: &[f32; BLOCK], split: bool, tail: &mut [f32; BLOCK], out: &mut [f32; BLOCK]) {
        const HALF: usize = BLOCK / 2;
        let mut rising = [0.0f32; BLOCK];
        let mut falling = [0.0f32; BLOCK];
        if split {
            let (first, second) = self.values.split_at_mut(HALF);
            self.short.run(spectrum, 0, 2, first);
            self.short.run(spectrum, 1, 2, second);
            for n in 0..HALF {
                rising[n] = first[n];
                rising[HALF + n] = -first[HALF - 1 - n];
                falling[n] = -second[HALF - 1 - n];
                falling[HALF + n] = -second[n];
            }
        } else {
            self.long.run(spectrum, 0, 1, &mut self.values);
            for n in 0..HALF {
                rising[n] = self.values[HALF + n];
                rising[HALF + n] = -self.values[BLOCK - 1 - n];
                falling[n] = -self.values[HALF - 1 - n];
                falling[HALF + n] = -self.values[n];
            }
        }
        for n in 0..BLOCK {
            out[n] = tail[n] - 2.0 * rising[n] * self.window[n];
            tail[n] = -2.0 * falling[n] * self.window[BLOCK - 1 - n];
        }
    }
}

/// Kaiser-Bessel derived window with alpha 5.
fn kaiser_bessel_window() -> [f32; BLOCK] {
    // Zeroth-order modified Bessel function of the first kind.
    let bessel = |x: f64| {
        let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
        while term > sum * 1e-17 {
            term *= (x / (2.0 * k)).powi(2);
            sum += term;
            k += 1.0;
        }
        sum
    };
    let weight = |n: usize| bessel(5.0 * PI * (1.0 - (2.0 * n as f64 / BLOCK as f64 - 1.0).powi(2)).max(0.0).sqrt());
    let total: f64 = (0..=BLOCK).map(weight).sum();
    let mut sum = 0.0;
    core::array::from_fn(|n| {
        sum += weight(n);
        (sum / total).sqrt() as f32
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(seed: u32) -> impl FnMut() -> f32 {
        let mut state = seed;
        move || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) as f32 / (1 << 23) as f32 - 1.0
        }
    }

    #[test]
    fn fast_transform_matches_the_definition() {
        let mut next = noise(7);
        let input: Vec<f32> = (0..128).map(|_| next()).collect();
        let mut out = vec![0.0; 128];
        Dct4::new(128).run(&input, 0, 1, &mut out);
        for (n, value) in out.iter().enumerate() {
            let exact: f64 = (0..128).map(|k| f64::from(input[k]) * (PI / 128.0 * (n as f64 + 0.5) * (k as f64 + 0.5)).cos()).sum();
            assert!((f64::from(*value) - exact).abs() < 1e-4, "{n}: {value} {exact}");
        }
    }

    /// The forward transform as the standard writes it: `alpha` is 0 for long blocks, -1 and 1 for the two short ones.
    fn forward(samples: &[f64], alpha: f64) -> Vec<f64> {
        let size = samples.len();
        (0..size / 2)
            .map(|k| {
                let odd = (2 * k + 1) as f64;
                let sum: f64 = samples
                    .iter()
                    .enumerate()
                    .map(|(n, x)| x * (2.0 * PI / (4 * size) as f64 * (2 * n + 1) as f64 * odd + PI / 4.0 * odd * (1.0 + alpha)).cos())
                    .sum();
                -2.0 / size as f64 * sum
            })
            .collect()
    }

    #[test]
    fn overlapping_blocks_give_back_the_sound_even_when_long_and_short_mix() {
        let mut next = noise(3);
        let sound: Vec<f64> = (0..BLOCK * 8).map(|_| f64::from(next())).collect();
        let mut imdct = Imdct::new();
        let window = imdct.window;
        let mut tail = [0.0; BLOCK];
        for block in 0..7 {
            let windowed: Vec<f64> = (0..2 * BLOCK)
                .map(|n| sound[block * BLOCK + n] * f64::from(window[n.min(2 * BLOCK - 1 - n)]))
                .collect();
            let split = block % 3 == 1;
            let spectrum: [f32; BLOCK] = if split {
                let (first, second) = (forward(&windowed[..BLOCK], -1.0), forward(&windowed[BLOCK..], 1.0));
                core::array::from_fn(|k| if k % 2 == 0 { first[k / 2] } else { second[k / 2] } as f32)
            } else {
                let values = forward(&windowed, 0.0);
                core::array::from_fn(|k| values[k] as f32)
            };
            let mut out = [0.0; BLOCK];
            imdct.run(&spectrum, split, &mut tail, &mut out);
            if block > 0 {
                for n in 0..BLOCK {
                    let expected = sound[block * BLOCK + n];
                    assert!((f64::from(out[n]) - expected).abs() < 1e-4, "block {block}, sample {n}: {} {expected}", out[n]);
                }
            }
        }
    }
}
