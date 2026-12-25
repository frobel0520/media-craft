//! Estimates how much noise the ear would miss in each band, from the spectrum of the sound itself.
//!
//! The steps follow the published ideas the standard also describes: energy per critical band, spreading over the
//! neighbours (Schroeder 1979), and a smaller allowance for tones than for noise (Johnston 1988).

use std::f64::consts::PI;

use super::filterbank::GRANULE;

pub const LONG: usize = 1024;
/// Loudness given to a full-scale tone when comparing with the threshold in quiet, in dB SPL.
const FULL_SCALE: f64 = 96.0;
/// How far below a masking tone or a masking noise the allowed noise lies, in dB.
const BELOW_TONE: f32 = 18.0;
const BELOW_NOISE: f32 = 6.0;
/// Extra care for low notes, fading out over this share of the critical bands.
const BELOW_LOW: f32 = 16.0;
const LOW_SHARE: f32 = 0.6;
/// Smaller parts of a sound's energy than this do not count for a neighbour.
const FAINTEST_SHARE: f32 = 1e-7;
const BELOW_SHORT: f32 = 9.0;
/// Above this frequency tones are no longer told apart from noise.
const TONE_LIMIT: f64 = 9000.0;
const TONELESS: f32 = 0.4;

fn bark(hertz: f64) -> f64 {
    13.0 * (0.00076 * hertz).atan() + 3.5 * (hertz / 7500.0).powi(2).atan()
}

/// Energy of the faintest audible tone, where a full-scale tone counts as one. Follows Terhardt (1979), but rises more
/// gently at the top, because many people hear more there than the original curve says.
fn quiet(hertz: f64) -> f64 {
    let khz = (hertz / 1000.0).max(0.02);
    let level = 3.64 * khz.powf(-0.8) - 6.5 * (-0.6 * (khz - 3.3).powi(2)).exp() + 0.0006 * khz.powi(4);
    10f64.powf((level.min(110.0) - FULL_SCALE) / 10.0)
}

/// How much of a sound covers noise `away` critical bands higher.
fn spread(away: f64) -> f64 {
    let away = away + 0.474;
    10f64.powf((15.81 + 7.5 * away - 17.5 * (1.0 + away * away).sqrt()) / 10.0)
}

#[derive(Clone, Copy, Default)]
struct Complex {
    re: f32,
    im: f32,
}

/// Fourier transform of one size with a Hann window in front.
struct Spectrum {
    window: Vec<f32>,
    roots: Vec<Complex>,
}

impl Spectrum {
    fn new(size: usize) -> Self {
        let turn = |at: usize| 2.0 * PI * at as f64 / size as f64;
        Self {
            window: (0..size).map(|at| (0.5 - 0.5 * (turn(at) + PI / size as f64).cos()) as f32).collect(),
            roots: (0..size / 2).map(|at| Complex { re: turn(at).cos() as f32, im: -turn(at).sin() as f32 }).collect(),
        }
    }

    /// The first half of the spectrum.
    fn run(&self, samples: &[f32], out: &mut Vec<Complex>) {
        let size = self.window.len();
        let shift = usize::BITS - size.trailing_zeros();
        out.clear();
        out.resize(size, Complex::default());
        for (at, (sample, weight)) in samples.iter().zip(&self.window).enumerate() {
            out[at.reverse_bits() >> shift].re = sample * weight;
        }
        let mut span = 1;
        while span < size {
            let step = size / (2 * span);
            for group in out.chunks_exact_mut(2 * span) {
                let (low, high) = group.split_at_mut(span);
                for (at, (a, b)) in low.iter_mut().zip(high).enumerate() {
                    let root = self.roots[at * step];
                    let turned = Complex { re: b.re * root.re - b.im * root.im, im: b.re * root.im + b.im * root.re };
                    *b = Complex { re: a.re - turned.re, im: a.im - turned.im };
                    *a = Complex { re: a.re + turned.re, im: a.im + turned.im };
                }
            }
            span *= 2;
        }
        out.truncate(size / 2);
    }
}

/// Allowed noise in silence for one scale-factor band, in line energy; `lines` cover all frequencies.
fn quiet_band(from: f64, width: f64, rate: u32, lines: usize) -> f64 {
    let hertz = |line: f64| line * f64::from(rate) / (2 * lines) as f64;
    let least = (0..=8).map(|part| quiet(hertz(from + f64::from(part) / 8.0 * width))).fold(f64::INFINITY, f64::min);
    // The ear adds up noise within a critical band only.
    least * (bark(hertz(from + width)) - bark(hertz(from))).max(1.0)
}

/// Everything about long transforms that depends only on the sample rate.
struct Scale {
    spectrum: Spectrum,
    /// First bin of each critical-band slice, then the end.
    slices: Vec<usize>,
    /// For every slice: the first one it reaches, and how much of its energy arrives there and at the ones after.
    spread: Vec<(usize, Vec<f32>)>,
    /// Allowed noise in silence, for every scale-factor band.
    quiet: Vec<f32>,
    /// For every scale-factor band: which slices it covers, and how many bins of each.
    bands: Vec<Vec<(usize, f32)>>,
    /// Turns bin energy into the energy of a frequency line.
    gain: f32,
}

impl Scale {
    fn new(size: usize, lines: usize, rate: u32, widths: &[u8]) -> Self {
        let hertz = |bin: f64| bin * f64::from(rate) / size as f64;
        let count = size / 2;
        let mut slices = vec![0];
        for bin in 1..count {
            if bark(hertz(bin as f64 + 0.5)) - bark(hertz((slices[slices.len() - 1] as f64 - 0.5).max(0.0))) > 0.34 {
                slices.push(bin);
            }
        }
        slices.push(count);
        let many = slices.len() - 1;
        let centre = |slice: usize| bark(hertz((slices[slice] + slices[slice + 1] - 1) as f64 / 2.0));
        let reach = |from: usize, to: usize| spread(centre(to) - centre(from));
        let sums: Vec<f64> = (0..many).map(|to| (0..many).map(|from| reach(from, to)).sum()).collect();
        let spreads = (0..many)
            .map(|from| {
                let shares: Vec<f32> = (0..many).map(|to| (reach(from, to) / sums[to]) as f32).collect();
                let heard = |share: &f32| *share > FAINTEST_SHARE;
                let first = shares.iter().position(heard).unwrap_or(from);
                let last = shares.iter().rposition(heard).unwrap_or(from);
                (first, shares[first..=last].to_vec())
            })
            .collect();
        // A tone of amplitude one has an energy of one summed over the lines.
        let gain = 2.0 / (0.375 * size as f64) / lines as f64;
        let per_bin = size as f64 / (2 * lines) as f64;
        let mut from = 0.0;
        let mut quiets = Vec::with_capacity(widths.len());
        let bands = widths
            .iter()
            .map(|width| {
                let to = from + f64::from(*width);
                quiets.push(quiet_band(from, f64::from(*width), rate, lines) as f32);
                let (low, high) = (from * per_bin, (to * per_bin).min(count as f64));
                from = to;
                (0..many)
                    .filter_map(|slice| {
                        let shared = (high.min(slices[slice + 1] as f64) - low.max(slices[slice] as f64)) / per_bin;
                        (shared > 0.0).then_some((slice, shared as f32))
                    })
                    .collect()
            })
            .collect();
        Self { spectrum: Spectrum::new(size), slices, spread: spreads, quiet: quiets, bands, gain: gain as f32 }
    }

    /// Allowed noise per bin in every slice, from its energy and how unpredictable it is (0 a tone, 1 noise).
    fn allow(&self, energy: &[f32], wild: &[f32]) -> Vec<f32> {
        let many = energy.len();
        let (mut loud, mut mixed) = (vec![0.0f32; many], vec![0.0f32; many]);
        for (((first, shares), energy), wild) in self.spread.iter().zip(energy).zip(wild) {
            let noisy = energy * wild;
            for ((loud, mixed), share) in loud[*first..].iter_mut().zip(&mut mixed[*first..]).zip(shares) {
                *loud += share * energy;
                *mixed += share * noisy;
            }
        }
        (0..many)
            .map(|to| {
                let (loud, mixed) = (loud[to], mixed[to]);
                if loud <= 0.0 {
                    return 0.0;
                }
                let tonal = (-0.299 - 0.43 * (mixed / loud).max(1e-6).ln()).clamp(0.0, 1.0);
                let low = (1.0 - to as f32 / (many as f32 * LOW_SHARE)).max(0.0);
                let below = tonal * BELOW_TONE + (1.0 - tonal) * BELOW_NOISE + low * BELOW_LOW;
                let width = (self.slices[to + 1] - self.slices[to]) as f32;
                loud * 10f32.powf(-below / 10.0) / width
            })
            .collect()
    }

    fn per_band<const N: usize>(&self, allowed: &[f32]) -> [f32; N] {
        let mut out = [0.0; N];
        for ((value, parts), quiet) in out.iter_mut().zip(&self.bands).zip(&self.quiet) {
            *value = (parts.iter().map(|(slice, bins)| allowed[*slice] * bins).sum::<f32>() * self.gain).max(*quiet);
        }
        out
    }
}

/// Shared by all channels.
pub struct Ear {
    long: Scale,
    /// For each short band: its width, its noise allowed in silence, and how much every other band adds to its cover.
    short: Vec<(f32, f32, Vec<f32>)>,
    tone_bins: usize,
}

/// What one channel remembers from granule to granule.
#[derive(Default)]
pub struct Memory {
    /// Length and direction of every bin, one and two granules ago.
    past: [Vec<(f32, Complex)>; 2],
    allowed: [Vec<f32>; 2],
    scratch: Vec<Complex>,
}

impl Ear {
    pub fn new(rate: u32, long: &[u8], short: &[u8]) -> Self {
        let lines = GRANULE / 3;
        let starts: Vec<f64> = short
            .iter()
            .scan(0.0, |start, width| {
                let from = *start;
                *start += f64::from(*width);
                Some(from)
            })
            .collect();
        let centre = |band: usize| bark((starts[band] + f64::from(short[band]) / 2.0) * f64::from(rate) / (2 * lines) as f64);
        Self {
            long: Scale::new(LONG, GRANULE, rate, long),
            short: (0..short.len())
                .map(|band| {
                    let width = f64::from(short[band]);
                    let from = (0..short.len()).map(|other| spread(centre(band) - centre(other)) as f32).collect();
                    (width as f32, quiet_band(starts[band], width, rate, lines) as f32, from)
                })
                .collect(),
            tone_bins: (TONE_LIMIT * LONG as f64 / f64::from(rate)) as usize,
        }
    }

    /// Allowed noise energy for each long band, from the samples around the middle of the granule's transform.
    /// `settled` tells that whatever started recently did so before this transform.
    pub fn long(&self, memory: &mut Memory, samples: &[f32], settled: bool) -> [f32; 22] {
        let scale = &self.long;
        let mut bins = std::mem::take(&mut memory.scratch);
        scale.spectrum.run(samples, &mut bins);
        let count = bins.len();
        for past in &mut memory.past {
            past.resize(count, Default::default());
        }
        let many = scale.slices.len() - 1;
        let (mut energy, mut wild) = (vec![0.0f32; many], vec![0.0f32; many]);
        for slice in 0..many {
            let range = scale.slices[slice]..scale.slices[slice + 1];
            for (at, bin) in range.clone().zip(&bins[range]) {
                let power = bin.re * bin.re + bin.im * bin.im;
                let mut surprise = TONELESS;
                if at < self.tone_bins {
                    let length = power.sqrt();
                    let unit = if length > 0.0 { Complex { re: bin.re / length, im: bin.im / length } } else { Complex::default() };
                    let ((near, near_unit), (far, far_unit)) = (memory.past[0][at], memory.past[1][at]);
                    let expected = 2.0 * near - far;
                    let twice = Complex {
                        re: near_unit.re * near_unit.re - near_unit.im * near_unit.im,
                        im: 2.0 * near_unit.re * near_unit.im,
                    };
                    let next = Complex {
                        re: twice.re * far_unit.re + twice.im * far_unit.im,
                        im: twice.im * far_unit.re - twice.re * far_unit.im,
                    };
                    let (re, im) = (bin.re - expected * next.re, bin.im - expected * next.im);
                    let whole = length + expected.abs();
                    surprise = if whole > 0.0 { ((re * re + im * im).sqrt() / whole).min(1.0) } else { 1.0 };
                    memory.past[1][at] = (near, near_unit);
                    memory.past[0][at] = (length, unit);
                }
                energy[slice] += power;
                wild[slice] += power * surprise;
            }
            if energy[slice] > 0.0 {
                wild[slice] /= energy[slice];
            }
        }
        memory.scratch = bins;
        let mut allowed = scale.allow(&energy, &wild);
        let fresh = allowed.clone();
        // Noise fills the whole transform, so sound that has only just begun must not hide it yet.
        if memory.allowed[1].len() == many && !settled {
            for (value, (near, far)) in allowed.iter_mut().zip(memory.allowed[0].iter().zip(&memory.allowed[1])) {
                *value = value.min(near * 2.0).min(far * 16.0);
            }
        }
        memory.allowed.swap(0, 1);
        memory.allowed[0] = fresh;
        scale.per_band(&allowed)
    }

    /// The same for one short transform, from the energy of its own bands.
    pub fn short(&self, energy: &[f32; 13]) -> [f32; 13] {
        core::array::from_fn(|band| {
            let (width, quiet, from) = &self.short[band];
            let density = energy.iter().zip(&self.short).zip(from).map(|((energy, (width, ..)), share)| energy / width * share).fold(0.0, f32::max);
            (density * width * 10f32.powf(-BELOW_SHORT / 10.0)).max(*quiet)
        })
    }
}

/// Finds sudden rises in loudness, which need short transforms.
pub struct Onsets {
    last: f32,
    /// Running loudness of what came before.
    level: f32,
}

/// Samples per step; a granule has twelve.
pub const STEP: usize = 48;
const RISE: f32 = 9.0;
const FLOOR: f32 = 1e-7;

impl Onsets {
    pub fn new() -> Self {
        Self { last: 0.0, level: 0.0 }
    }

    /// Looks at one granule's worth of samples and tells whether anything in it starts suddenly.
    pub fn run(&mut self, samples: &[f32]) -> bool {
        let mut found = false;
        for part in samples.as_chunks::<STEP>().0 {
            let mut energy = 0.0;
            for sample in part {
                // Low notes rise slowly and hide more, so the difference between samples counts.
                let change = sample - self.last;
                self.last = *sample;
                energy += change * change;
            }
            energy /= STEP as f32;
            found |= energy > FLOOR && energy > self.level * RISE;
            self.level += (energy - self.level) * if energy > self.level { 0.5 } else { 0.2 };
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::super::filterbank::{transform, Block, Polyphase, Tables, BANDS, SLOTS};
    use super::super::tables::{LONG_BANDS, SHORT_BANDS};
    use super::*;

    fn sine(hertz: f64, level: f64) -> impl Fn(usize) -> f32 {
        move |at| (level * (2.0 * PI * hertz * at as f64 / 44_100.0).sin()) as f32
    }

    #[test]
    fn measures_energy_on_the_scale_of_the_frequency_lines() {
        let tables = Tables::new();
        let mut filter = Polyphase::new();
        let sound: Vec<f32> = (0..GRANULE * 5).map(sine(3000.0, 0.5)).collect();
        let mut before = [[0.0; BANDS]; SLOTS];
        let mut energy = 0.0;
        for part in sound.chunks(GRANULE) {
            let now = filter.run(&tables, part);
            energy = transform(&tables, &before, &now, Block::Long).iter().map(|line| line * line).sum::<f32>();
            before = now;
        }
        let scale = Scale::new(LONG, GRANULE, 44_100, &LONG_BANDS[0]);
        let mut bins = Vec::new();
        scale.spectrum.run(&sound[1000..], &mut bins);
        let seen = bins.iter().map(|bin| bin.re * bin.re + bin.im * bin.im).sum::<f32>() * scale.gain * 1152.0 / 1024.0;
        assert!((0.1..0.4).contains(&energy), "{energy}");
        assert!((0.24..0.26).contains(&seen), "{seen}");
    }

    #[test]
    fn allows_more_noise_near_loud_sound_and_less_for_tones() {
        let ear = Ear::new(44_100, &LONG_BANDS[0], &SHORT_BANDS[0]);
        let mut memory = Memory::default();
        let sound: Vec<f32> = (0..GRANULE * 8).map(sine(1000.0, 0.5)).collect();
        let mut tone = [0.0; 22];
        for at in 0..6 {
            tone = ear.long(&mut memory, &sound[at * GRANULE..at * GRANULE + LONG], false);
        }
        let quiet = ear.long(&mut Memory::default(), &[0.0; LONG], false);
        let near = (0..22).max_by(|a, b| (tone[*a] / quiet[*a]).total_cmp(&(tone[*b] / quiet[*b]))).unwrap_or(0);
        assert!((5..=8).contains(&near), "{near}");
        assert!(tone[near] > quiet[near] * 1000.0);
        assert!(quiet.iter().chain(&tone).all(|value| value.is_finite() && *value > 0.0));

        let mut state = 3u32;
        let noise: Vec<f32> = (0..GRANULE * 8)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (state >> 16) as f32 / 65536.0 - 0.5
            })
            .collect();
        let mut memory = Memory::default();
        let mut allowed = [0.0; 22];
        for at in 0..6 {
            allowed = ear.long(&mut memory, &noise[at * GRANULE..at * GRANULE + LONG], false);
        }
        // White noise of this level has 2 × 1/12 / 576 per line; about 6 dB less may be added.
        let share = allowed[10] / 10.0 / (2.0 / 12.0 / 576.0);
        assert!((0.1..0.4).contains(&share), "{share}");
    }

    #[test]
    fn notices_a_clap_but_not_a_steady_tone() {
        let mut onsets = Onsets::new();
        let tone: Vec<f32> = (0..GRANULE * 6).map(sine(700.0, 0.3)).collect();
        let found: Vec<bool> = tone.chunks(GRANULE).map(|part| onsets.run(part)).collect();
        assert_eq!(found[1..], [false; 5]);
        let mut clap = tone[..GRANULE].to_vec();
        for (at, value) in clap[300..340].iter_mut().enumerate() {
            *value += if at % 2 == 0 { 0.6 } else { -0.6 };
        }
        assert!(onsets.run(&clap));
    }
}
