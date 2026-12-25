//! AC-3 sound decoder, written from the published standard (ATSC A/52, also ETSI TS 102 366).
//!
//! Camcorders, TV recordings and many MKV files use AC-3, which most browsers cannot play.
//! Surround sound is mixed down to stereo with the levels the stream asks for.

use crate::ac3_bits::{Allocator, Channel, Correction, Model};
use crate::imdct::{BLOCK, Imdct};

/// Samples per channel in one frame.
pub const FRAME_SAMPLES: usize = BLOCKS * BLOCK;
const BLOCKS: usize = 6;
/// Five full channels at most, then low frequencies.
const LFE: usize = 5;
const CHANNELS: usize = 6;
const COUPLING: usize = 6;
const LFE_END: usize = 7;
const RATES: [u32; 3] = [48_000, 44_100, 32_000];
const KBITS: [usize; 19] = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
/// Full channels for each channel layout; layout 0 is two separate mono programmes.
const FULL_CHANNELS: [usize; 8] = [2, 1, 2, 3, 3, 4, 4, 5];
/// Where stereo pairs swap left and right for sum and difference.
const SUM_BANDS: [usize; 5] = [13, 25, 37, 61, 253];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ac3Error {
    /// Not an AC-3 frame, or a variant this decoder does not know, such as E-AC-3.
    Unsupported,
    /// Cut off or changed on the way, as in a TV recording with bad reception.
    Damaged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ac3Header {
    pub sample_rate: u32,
    /// Bytes in the whole frame.
    pub size: usize,
    /// 1 or 2 after mixing down.
    pub channels: usize,
    layout: usize,
    rate: usize,
}

/// Reads the first bytes of a frame.
pub fn parse_header(data: &[u8]) -> Result<Ac3Header, Ac3Error> {
    if data.len() < 7 || data[..2] != [0x0b, 0x77] {
        return Err(Ac3Error::Unsupported);
    }
    let rate = usize::from(data[4] >> 6);
    let code = usize::from(data[4] & 63);
    if rate == 3 || code >= 2 * KBITS.len() || data[5] >> 3 > 8 {
        return Err(Ac3Error::Unsupported);
    }
    let kbits = KBITS[code / 2];
    let words = match rate {
        0 => 2 * kbits,
        // 44.1 kHz does not divide evenly, so some frames are one word longer.
        1 => kbits * 1000 * FRAME_SAMPLES / (44_100 * 16) + code % 2,
        _ => 3 * kbits,
    };
    let layout = usize::from(data[6] >> 5);
    Ok(Ac3Header { sample_rate: RATES[rate], size: 2 * words, channels: if layout == 1 { 1 } else { 2 }, layout, rate })
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    /// Up to 16 bits. Past the end it reads zeros; `at` shows that afterwards.
    fn read(&mut self, count: usize) -> usize {
        let byte = self.at / 8;
        let get = |n: usize| self.data.get(byte + n).copied().map_or(0, u32::from);
        let window = get(0) << 16 | get(1) << 8 | get(2);
        let value = (window >> (24 - self.at % 8 - count)) & ((1 << count) - 1);
        self.at += count;
        value as usize
    }

    fn flag(&mut self) -> bool {
        self.read(1) == 1
    }
}

/// What later blocks of a frame may reuse from earlier ones.
struct State {
    coupled: [bool; LFE],
    coupling: bool,
    couple_start: usize,
    couple_end: usize,
    /// Which coordinate each of the 18 coupling bands uses.
    couple_band: [usize; 18],
    couple_bands: usize,
    scale: [[f32; 18]; LFE],
    phases: bool,
    inverted: [bool; 18],
    sums: [bool; 4],
    end: [usize; LFE],
    /// Room for the last group, which may run past the end.
    exponents: [[u8; BLOCK + 16]; CHANNELS + 1],
    known: [bool; CHANNELS + 1],
    model: Model,
    coarse_snr: i32,
    fine_snr: [i32; CHANNELS + 1],
    fast_gain: [usize; CHANNELS + 1],
    leaks: (i32, i32),
    corrections: [Correction; CHANNELS + 1],
    gain: [f32; 2],
}

pub struct Ac3Decoder {
    allocator: Allocator,
    imdct: Imdct,
    tails: [[f32; BLOCK]; CHANNELS],
    noise: u32,
    mix: MixLevels,
    /// All channels as stored: left, centre, right, surrounds; low frequencies last.
    planes: Vec<[f32; FRAME_SAMPLES]>,
}

impl Default for Ac3Decoder {
    fn default() -> Self {
        Self::new()
    }
}

impl Ac3Decoder {
    pub fn new() -> Self {
        Self {
            allocator: Allocator::new(),
            imdct: Imdct::new(),
            tails: [[0.0; BLOCK]; CHANNELS],
            noise: 1,
            mix: MixLevels::default(),
            planes: vec![[0.0; FRAME_SAMPLES]; CHANNELS],
        }
    }

    /// Decodes one frame into `out`: all samples of the first channel, then all of the second.
    /// A damaged frame gives an error and silence, which starts softly. The next frame can still be decoded.
    pub fn decode(&mut self, frame: &[u8], out: &mut Vec<f32>) -> Result<Ac3Header, Ac3Error> {
        out.clear();
        let header = parse_header(frame)?;
        let result = self.decode_planes(frame, header);
        if let Ok(mix) = result {
            self.mix = mix;
        } else {
            self.fade_planes();
        }
        mix_down(&self.planes, header.layout, self.mix, out);
        result.map(|_| header)
    }

    /// Lets the sound of the last good block die away, then stays silent.
    fn fade_planes(&mut self) {
        for (plane, tail) in self.planes.iter_mut().zip(&mut self.tails) {
            plane.fill(0.0);
            let mut samples = [0.0; BLOCK];
            self.imdct.run(&[0.0; BLOCK], false, tail, &mut samples);
            plane[..BLOCK].copy_from_slice(&samples);
        }
    }

    fn decode_planes(&mut self, frame: &[u8], header: Ac3Header) -> Result<MixLevels, Ac3Error> {
        let frame = frame.get(..header.size).ok_or(Ac3Error::Damaged)?;
        if checksum(&frame[2..]) != 0 {
            return Err(Ac3Error::Damaged);
        }
        let mut bits = Bits { data: frame, at: 6 * 8 };
        let layout = bits.read(3);
        let centre = if layout & 1 == 1 && layout != 1 { [0.707_106_77, 0.594_603_54, 0.5, 0.594_603_54][bits.read(2)] } else { 0.0 };
        let surround = if layout & 4 == 4 { [0.707_106_77, 0.5, 0.0, 0.5][bits.read(2)] } else { 0.0 };
        if layout == 2 {
            bits.read(2);
        }
        let lfe = bits.flag();
        skip_programme_info(&mut bits);
        if layout == 0 {
            skip_programme_info(&mut bits);
        }
        bits.read(2);
        for _ in 0..2 {
            if bits.flag() {
                bits.read(14);
            }
        }
        if bits.flag() {
            let bytes = bits.read(6) + 1;
            bits.at += 8 * bytes;
        }

        let full = FULL_CHANNELS[layout];
        let mut state = State {
            coupled: [false; LFE],
            coupling: false,
            couple_start: 0,
            couple_end: 0,
            couple_band: [0; 18],
            couple_bands: 0,
            scale: [[0.0; 18]; LFE],
            phases: false,
            inverted: [false; 18],
            sums: [false; 4],
            end: [0; LFE],
            exponents: [[0; BLOCK + 16]; CHANNELS + 1],
            known: [false; CHANNELS + 1],
            model: Model { rate: header.rate, ..Model::default() },
            coarse_snr: 0,
            fine_snr: [0; CHANNELS + 1],
            fast_gain: [0; CHANNELS + 1],
            leaks: (0, 0),
            corrections: [Correction::default(); CHANNELS + 1],
            gain: [1.0; 2],
        };
        for block in 0..BLOCKS {
            self.decode_block(&mut bits, &mut state, block, layout, full, lfe)?;
        }
        if bits.at > 8 * frame.len() {
            return Err(Ac3Error::Damaged);
        }
        Ok(MixLevels { centre, surround })
    }

    fn decode_block(&mut self, bits: &mut Bits<'_>, state: &mut State, block: usize, layout: usize, full: usize, lfe: bool) -> Result<(), Ac3Error> {
        let mut split = [false; CHANNELS];
        let mut fill = [false; LFE];
        split[..full].fill_with(|| bits.flag());
        fill[..full].fill_with(|| bits.flag());
        for gain in &mut state.gain[..if layout == 0 { 2 } else { 1 }] {
            if bits.flag() {
                *gain = playback_gain(bits.read(8));
            }
        }

        read_coupling(bits, state, block, layout, full)?;
        if layout == 2 && bits.flag() {
            let bands = match state.couple_start {
                _ if !state.coupling => 4,
                37 => 2,
                49 | 61 => 3,
                _ => 4,
            };
            state.sums[..bands].fill_with(|| bits.flag());
        }
        read_exponents(bits, state, full, lfe)?;
        read_model(bits, state, block, full, lfe)?;
        if bits.flag() {
            let bytes = bits.read(9);
            bits.at += 8 * bytes;
        }

        let mut spectra = self.read_values(bits, state, &fill, full, lfe);
        if layout == 2 {
            let end = if state.coupling { state.couple_start } else { BLOCK };
            let (left, right) = spectra.split_at_mut(1);
            for (band, _) in state.sums.iter().enumerate().filter(|(_, on)| **on) {
                for bin in SUM_BANDS[band]..SUM_BANDS[band + 1].min(end) {
                    (left[0][bin], right[0][bin]) = (left[0][bin] + right[0][bin], left[0][bin] - right[0][bin]);
                }
            }
        }

        for channel in (0..full).chain(lfe.then_some(LFE)) {
            let gain = state.gain[usize::from(layout == 0 && channel == 1)];
            // Before the transform, so that the overlap smooths every change.
            spectra[channel].iter_mut().for_each(|value| *value *= gain);
            let mut samples = [0.0; BLOCK];
            self.imdct.run(&spectra[channel], split[channel], &mut self.tails[channel], &mut samples);
            self.planes[channel][block * BLOCK..][..BLOCK].copy_from_slice(&samples);
        }
        Ok(())
    }

    /// Reads the values of every channel and spreads the shared high frequencies over the channels that use them.
    fn read_values(&mut self, bits: &mut Bits<'_>, state: &State, fill: &[bool; LFE], full: usize, lfe: bool) -> [[f32; BLOCK]; CHANNELS] {
        let mut spectra = [[0.0f32; BLOCK]; CHANNELS];
        let mut groups = Groups::default();
        let mut shared: Option<([f32; BLOCK], [u8; BLOCK])> = None;
        for channel in 0..full {
            let own_end = if state.coupled[channel] { state.couple_start } else { state.end[channel] };
            let mut quantizers = [0u8; BLOCK];
            self.allocate(state, channel, 0, own_end, &mut quantizers);
            for bin in 0..own_end {
                let value = match quantizers[bin] {
                    0 if fill[channel] => self.next_noise(),
                    0 => 0.0,
                    quantizer => groups.read(bits, quantizer),
                };
                spectra[channel][bin] = value * power(state.exponents[channel][bin]);
            }
            if !state.coupled[channel] {
                continue;
            }
            let (values, quantizers) = &*shared.get_or_insert_with(|| {
                let mut quantizers = [0u8; BLOCK];
                let mut values = [0.0; BLOCK];
                self.allocate(state, COUPLING, state.couple_start, state.couple_end, &mut quantizers);
                for bin in state.couple_start..state.couple_end {
                    if quantizers[bin] > 0 {
                        values[bin] = groups.read(bits, quantizers[bin]);
                    }
                }
                (values, quantizers)
            });
            for bin in state.couple_start..state.couple_end {
                let band = state.couple_band[(bin - state.couple_start) / 12];
                // Every channel gets its own noise, or they would all sound alike.
                let value = if quantizers[bin] == 0 && fill[channel] { self.next_noise() } else { values[bin] };
                let sign = if channel == 1 && state.phases && state.inverted[band] { -1.0 } else { 1.0 };
                spectra[channel][bin] = value * power(state.exponents[COUPLING][bin]) * state.scale[channel][band] * sign;
            }
        }
        if lfe {
            let mut quantizers = [0u8; BLOCK];
            self.allocate(state, LFE, 0, LFE_END, &mut quantizers);
            for bin in 0..LFE_END {
                if quantizers[bin] > 0 {
                    spectra[LFE][bin] = groups.read(bits, quantizers[bin]) * power(state.exponents[LFE][bin]);
                }
            }
        }
        spectra
    }

    fn allocate(&self, state: &State, channel: usize, start: usize, end: usize, out: &mut [u8; BLOCK]) {
        // All offsets at zero means that nothing was stored for any channel.
        if state.coarse_snr == 0 && state.fine_snr.iter().all(|fine| *fine == 0) {
            return;
        }
        self.allocator.run(
            state.model,
            Channel {
                exponents: &state.exponents[channel],
                start,
                end,
                fast_gain: state.fast_gain[channel],
                snr: (((state.coarse_snr - 15) << 4) + state.fine_snr[channel]) << 2,
                leaks: if channel == COUPLING { state.leaks } else { (0, 0) },
                correction: &state.corrections[channel],
            },
            out,
        );
    }

    /// Quiet noise in place of values too small to store, so that they do not leave holes.
    fn next_noise(&mut self) -> f32 {
        self.noise = self.noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.noise as i32) as f32 / 2_147_483_648.0 * core::f32::consts::FRAC_1_SQRT_2
    }
}

/// Loudness, language and production notes; only their length matters here.
fn skip_programme_info(bits: &mut Bits<'_>) {
    bits.read(5);
    for length in [8, 8, 7] {
        if bits.flag() {
            bits.read(length);
        }
    }
}

fn read_coupling(bits: &mut Bits<'_>, state: &mut State, block: usize, layout: usize, full: usize) -> Result<(), Ac3Error> {
    if bits.flag() {
        state.coupled = [false; LFE];
        state.coupling = bits.flag();
        state.phases = false;
        if state.coupling {
            state.coupled[..full].fill_with(|| bits.flag());
            if layout == 2 {
                state.phases = bits.flag();
            }
            let (first, last) = (bits.read(4), bits.read(4) + 3);
            if first >= last {
                return Err(Ac3Error::Damaged);
            }
            state.couple_start = 37 + 12 * first;
            state.couple_end = 37 + 12 * last;
            state.couple_bands = 1;
            state.couple_band[0] = 0;
            for band in 1..last - first {
                state.couple_bands += usize::from(!bits.flag());
                state.couple_band[band] = state.couple_bands - 1;
            }
            state.inverted = [false; 18];
        }
    } else if block == 0 {
        return Err(Ac3Error::Damaged);
    }
    if !state.coupling {
        return Ok(());
    }
    let mut changed = false;
    for channel in 0..full {
        if !state.coupled[channel] || !bits.flag() {
            continue;
        }
        changed = true;
        let shift = 3 * bits.read(2);
        for band in 0..state.couple_bands {
            let (exponent, mantissa) = (bits.read(4), bits.read(4));
            let value = if exponent == 15 { mantissa as f32 / 16.0 } else { (mantissa + 16) as f32 / 32.0 };
            state.scale[channel][band] = 8.0 * value / (1u32 << (exponent + shift)) as f32;
        }
    }
    if state.phases && changed {
        state.inverted[..state.couple_bands].fill_with(|| bits.flag());
    }
    Ok(())
}

fn read_exponents(bits: &mut Bits<'_>, state: &mut State, full: usize, lfe: bool) -> Result<(), Ac3Error> {
    let couple = if state.coupling { bits.read(2) } else { 0 };
    let mut strategies = [0; LFE];
    strategies[..full].fill_with(|| bits.read(2));
    let low = lfe && bits.flag();
    let changed = || strategies.into_iter().enumerate().filter(|(_, strategy)| *strategy > 0);
    for (channel, _) in changed() {
        state.end[channel] = if state.coupled[channel] {
            state.couple_start
        } else {
            let code = bits.read(6);
            if code > 60 {
                return Err(Ac3Error::Damaged);
            }
            37 + 3 * (code + 12)
        };
    }
    if couple > 0 {
        let first = 2 * bits.read(4) as i32;
        let size = 1 << (couple - 1);
        let (start, end) = (state.couple_start, state.couple_end);
        read_steps(bits, first, (end - start) / (3 * size), size, &mut state.exponents[COUPLING][start..])?;
        state.known[COUPLING] = true;
    }
    for (channel, strategy) in changed() {
        let first = bits.read(4);
        let size = 1 << (strategy - 1);
        state.exponents[channel][0] = first as u8;
        read_steps(bits, first as i32, (state.end[channel] - 1).div_ceil(3 * size), size, &mut state.exponents[channel][1..])?;
        bits.read(2);
        state.known[channel] = true;
    }
    if low {
        let first = bits.read(4);
        state.exponents[LFE][0] = first as u8;
        read_steps(bits, first as i32, 2, 1, &mut state.exponents[LFE][1..])?;
        state.known[LFE] = true;
    }
    let ready = (0..full).chain(lfe.then_some(LFE)).chain(state.coupling.then_some(COUPLING)).all(|channel| state.known[channel]);
    if ready { Ok(()) } else { Err(Ac3Error::Damaged) }
}

/// Exponents come as steps of -2 to 2 from the one before, three to a group; each may count for 1, 2 or 4 values.
fn read_steps(bits: &mut Bits<'_>, mut exponent: i32, groups: usize, size: usize, out: &mut [u8]) -> Result<(), Ac3Error> {
    let mut places = out.chunks_mut(size);
    for _ in 0..groups {
        let group = bits.read(7) as i32;
        for step in [group / 25, group / 5 % 5, group % 5] {
            exponent += step - 2;
            if group >= 125 || !(0..=24).contains(&exponent) {
                return Err(Ac3Error::Damaged);
            }
            places.next().ok_or(Ac3Error::Damaged)?.fill(exponent as u8);
        }
    }
    Ok(())
}

fn read_model(bits: &mut Bits<'_>, state: &mut State, block: usize, full: usize, lfe: bool) -> Result<(), Ac3Error> {
    if bits.flag() {
        state.model = Model {
            slow_decay: bits.read(2),
            fast_decay: bits.read(2),
            slow_gain: bits.read(2),
            knee: bits.read(2),
            floor: bits.read(3),
            rate: state.model.rate,
        };
    } else if block == 0 {
        return Err(Ac3Error::Damaged);
    }
    let channels = || state.coupling.then_some(COUPLING).into_iter().chain(0..full);
    if bits.flag() {
        state.coarse_snr = bits.read(6) as i32;
        // Channels that are not in use must not count when all levels are zero.
        state.fine_snr = [0; CHANNELS + 1];
        for channel in channels().chain(lfe.then_some(LFE)) {
            state.fine_snr[channel] = bits.read(4) as i32;
            state.fast_gain[channel] = bits.read(3);
        }
    } else if block == 0 {
        return Err(Ac3Error::Damaged);
    }
    if state.coupling && bits.flag() {
        state.leaks = (((bits.read(3) as i32) << 8) + 768, ((bits.read(3) as i32) << 8) + 768);
    }
    if bits.flag() {
        let mut codes = [0; CHANNELS + 1];
        for channel in channels() {
            codes[channel] = bits.read(2);
        }
        for channel in channels() {
            match codes[channel] {
                0 => {}
                1 => {
                    let correction = &mut state.corrections[channel];
                    correction.count = bits.read(3) + 1;
                    correction.segments[..correction.count].fill_with(|| (bits.read(5) as u8, bits.read(4) as u8, bits.read(3) as u8));
                }
                _ => state.corrections[channel].count = 0,
            }
        }
    }
    Ok(())
}

/// The three smallest quantizers pack several values into one code, across channels within a block.
#[derive(Default)]
struct Groups {
    waiting: [([f32; 2], usize); 3],
}

impl Groups {
    fn read(&mut self, bits: &mut Bits<'_>, quantizer: u8) -> f32 {
        // Values are spread evenly over an odd number of levels.
        let level = |code: usize, levels: usize| (2 * code as i32 + 1 - levels as i32) as f32 / levels as f32;
        let (slot, levels, count, size) = match quantizer {
            1 => (0, 3, 3, 5),
            2 => (1, 5, 3, 7),
            4 => (2, 11, 2, 7),
            3 => return level(bits.read(3), 7),
            5 => return level(bits.read(4), 15),
            _ => {
                let size = match quantizer {
                    14 => 14,
                    15 => 16,
                    _ => usize::from(quantizer) - 1,
                };
                let code = bits.read(size) as i32;
                let half = 1 << (size - 1);
                return if code >= half { code - 2 * half } else { code } as f32 / half as f32;
            }
        };
        let (values, left) = &mut self.waiting[slot];
        if *left > 0 {
            *left -= 1;
            return values[*left];
        }
        let code = bits.read(size);
        *left = count - 1;
        values[0] = level(code % levels, levels);
        if count == 2 {
            return level(code / levels, levels);
        }
        values[1] = level(code / levels % levels, levels);
        level(code / (levels * levels), levels)
    }
}

fn power(exponent: u8) -> f32 {
    1.0 / (1u32 << exponent) as f32
}

/// Volume the maker asked for, in steps of 6 dB with finer ones in between.
fn playback_gain(code: usize) -> f32 {
    let coarse = ((code >> 5) as i32 ^ 4) - 4;
    (32 + (code & 31)) as f32 / 32.0 * 2f32.powi(coarse)
}

#[derive(Debug, Clone, Copy, Default)]
struct MixLevels {
    centre: f32,
    surround: f32,
}

fn mix_down(planes: &[[f32; FRAME_SAMPLES]], layout: usize, levels: MixLevels, out: &mut Vec<f32>) {
    let MixLevels { centre, surround } = levels;
    // A single surround channel goes to both sides, so each side gets half of its power.
    let single = surround * core::f32::consts::FRAC_1_SQRT_2;
    let sides: [&[(usize, f32)]; 2] = match layout {
        1 => [&[(0, 1.0)], &[]],
        3 => [&[(0, 1.0), (1, centre)], &[(2, 1.0), (1, centre)]],
        4 => [&[(0, 1.0), (2, single)], &[(1, 1.0), (2, single)]],
        5 => [&[(0, 1.0), (1, centre), (3, single)], &[(2, 1.0), (1, centre), (3, single)]],
        6 => [&[(0, 1.0), (2, surround)], &[(1, 1.0), (3, surround)]],
        7 => [&[(0, 1.0), (1, centre), (3, surround)], &[(2, 1.0), (1, centre), (4, surround)]],
        _ => [&[(0, 1.0)], &[(1, 1.0)]],
    };
    for side in sides.into_iter().filter(|side| !side.is_empty()) {
        // Never louder than full scale, however the channels add up.
        let total: f32 = side.iter().map(|(_, level)| level).sum();
        out.extend((0..FRAME_SAMPLES).map(|n| side.iter().map(|(channel, level)| planes[*channel][n] * level).sum::<f32>() / total));
    }
}

/// CRC-16 with polynomial 0x8005. An intact frame comes out as zero.
fn checksum(data: &[u8]) -> u16 {
    data.iter().fold(0u16, |sum, byte| {
        (0..8).fold(sum ^ u16::from(*byte) << 8, |sum, _| if sum & 0x8000 == 0 { sum << 1 } else { sum << 1 ^ 0x8005 })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 440 Hz tone, 64 kbit/s mono at 48 kHz.
    const TONE: &[u8] = include_bytes!("../fixtures/tone.ac3");
    /// Random values in five full channels plus low frequencies, with every tool of the format in use.
    const MIXED: &[u8] = include_bytes!("../fixtures/mixed.ac3");

    fn decode_all(data: &[u8]) -> Vec<Vec<f32>> {
        let mut decoder = Ac3Decoder::new();
        let (mut at, mut frames) = (0, Vec::new());
        while at < data.len() {
            let mut out = Vec::new();
            at += decoder.decode(&data[at..], &mut out).unwrap().size;
            frames.push(out);
        }
        frames
    }

    fn with_checksum(mut frame: Vec<u8>) -> Vec<u8> {
        let end = frame.len() - 2;
        let sum = checksum(&frame[2..end]);
        frame[end..].copy_from_slice(&sum.to_be_bytes());
        frame
    }

    #[test]
    fn reads_the_header() {
        let tone = parse_header(TONE).unwrap();
        assert_eq!((tone.sample_rate, tone.size, tone.channels), (48_000, 256, 1));
        let mixed = parse_header(MIXED).unwrap();
        assert_eq!((mixed.sample_rate, mixed.size, mixed.channels), (48_000, 2_560, 2));
        // 44.1 kHz, 128 kbit/s: one word longer in every other frame.
        assert_eq!(parse_header(&[0x0b, 0x77, 0, 0, 0x50, 0x40, 0x40]).unwrap().size, 556);
        assert_eq!(parse_header(&[0x0b, 0x77, 0, 0, 0x51, 0x40, 0x40]).unwrap().size, 558);
    }

    #[test]
    fn refuses_other_formats() {
        for data in [&b""[..], b"\x0b\x77", b"\xff\xf1\x50\x80\x00\x1f\xfc\x00", &[0x0b, 0x77, 0, 0, 0xc0, 0x40, 0x40], &[0x0b, 0x77, 0, 0, 0x26, 0x40, 0x40]] {
            assert_eq!(parse_header(data), Err(Ac3Error::Unsupported));
        }
        // E-AC-3 starts the same but has a higher version number.
        assert_eq!(parse_header(&[0x0b, 0x77, 0, 0, 0x14, 16 << 3, 0x40]), Err(Ac3Error::Unsupported));
    }

    #[test]
    fn decodes_a_tone() {
        let sound = decode_all(TONE).concat();
        assert_eq!(sound.len(), 5 * FRAME_SAMPLES);
        // Compare with a sine and cosine over 50 whole turns, after the first frame has faded in.
        let part = &sound[2_000..2_000 + 48_000 * 5 / 44];
        let step = core::f32::consts::TAU * 440.0 / 48_000.0;
        let sum = |wave: fn(f32) -> f32| part.iter().enumerate().map(|(n, value)| value * wave(step * n as f32)).sum::<f32>() * 2.0 / part.len() as f32;
        let level = sum(f32::sin).hypot(sum(f32::cos));
        assert!((level - 0.125).abs() < 0.002, "{level}");
        let power = part.iter().map(|value| value * value).sum::<f32>() / part.len() as f32;
        assert!((power / (level * level / 2.0) - 1.0).abs() < 0.01, "{power}");
    }

    #[test]
    fn decodes_every_tool() {
        let frames = decode_all(MIXED);
        let sound: [Vec<f32>; 2] = [0, 1].map(|side| frames.iter().flat_map(|frame| frame[side * FRAME_SAMPLES..][..FRAME_SAMPLES].to_vec()).collect());
        // Values from another decoder, used only through its command line.
        for (at, left, right) in [
            (300, -0.776_863, -0.630_318),
            (730, 1.685_58, 1.175_11),
            (1_160, -0.120_877, 0.679_754),
            (1_590, -0.843_665, -0.972_577),
            (2_020, 0.037_24, -0.371_067),
            (2_450, 0.199_437, 0.087_437),
            (2_880, 0.141_364, 1.576_45),
            (3_310, 1.726_52, 0.916_341),
            (3_740, 0.500_753, 0.962_224),
            (4_170, -0.125_963, 0.052_996),
            (4_600, 0.022_929, -0.175_177),
        ] {
            assert!((sound[0][at] - left).abs() < 3e-5 && (sound[1][at] - right).abs() < 3e-5, "{at}: {} {}", sound[0][at], sound[1][at]);
        }
    }

    #[test]
    fn stays_silent_in_a_damaged_frame_and_goes_on() {
        let mut data = TONE.to_vec();
        data[2 * 256 + 100] ^= 1;
        let (mut decoder, mut out) = (Ac3Decoder::new(), Vec::new());
        let results: Vec<_> = data.chunks(256).map(|frame| (decoder.decode(frame, &mut out).map(|header| header.size), out.clone())).collect();
        assert_eq!(results.iter().map(|(result, _)| *result).collect::<Vec<_>>(), [Ok(256), Ok(256), Err(Ac3Error::Damaged), Ok(256), Ok(256)]);
        let damaged = &results[2].1;
        assert_eq!(damaged.len(), FRAME_SAMPLES);
        assert!((damaged[0] - results[1].1[FRAME_SAMPLES - 1]).abs() < 0.01, "no click");
        assert!(damaged[BLOCK..].iter().all(|value| *value == 0.0));
        assert_eq!(decoder.decode(&TONE[..200], &mut out).map(|_| ()), Err(Ac3Error::Damaged));
        assert_eq!(decoder.decode(b"text...", &mut out).map(|_| ()), Err(Ac3Error::Unsupported));
        assert!(out.is_empty());
    }

    #[test]
    fn survives_any_contents() {
        let mut seed = 7u32;
        let mut random = move || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as u8
        };
        let (mut decoder, mut out) = (Ac3Decoder::new(), Vec::new());
        for round in 0..600 {
            let source = if round % 2 == 0 { &TONE[..256] } else { &MIXED[..2_560] };
            let mut frame = source.to_vec();
            if round % 3 == 0 {
                frame[6..].fill_with(&mut random);
            } else {
                for _ in 0..=round % 7 {
                    let at = 6 + (usize::from(random()) << 8 | usize::from(random())) % (frame.len() - 6);
                    frame[at] = random();
                }
            }
            let result = decoder.decode(&with_checksum(frame), &mut out);
            assert!(matches!(result, Ok(_) | Err(Ac3Error::Damaged)));
            assert!(out.len().is_multiple_of(FRAME_SAMPLES) && !out.is_empty());
        }
    }
}
