//! MP3 (MPEG-1 Layer III) encoder, written from ISO/IEC 11172-3 for constant bitrates at 32, 44.1 and 48 kHz.

#[cfg(test)]
mod decode;
mod filterbank;
mod hearing;
mod huffman;
mod quantize;
mod tables;

use std::collections::VecDeque;

use filterbank::{transform, BandSamples, Block, Polyphase, Tables, BANDS, GRANULE, SLOTS};
use hearing::{Ear, Memory, Onsets, LONG};
use huffman::{Bits, Coder, Regions};
use quantize::{fit, Coded, Item, Powers, COARSEST, FINEST};
use tables::{BITRATES, FACTOR_BITS, LONG_BANDS, RATES, SHORT_BANDS};

/// Samples per channel in one frame.
pub const FRAME: usize = 2 * GRANULE;
/// Silence a decoder puts before the sound, on top of its own 529 samples.
pub const DELAY: usize = 528;
/// Samples a decoder adds on its own.
pub const DECODER_DELAY: usize = 529;

/// A transform's middle lies this many samples before the granule that completes it.
const FILTER_DELAY: usize = 240;
/// A sudden start this long before the middle or later needs short transforms.
const ONSET_LEAD: usize = 192;
/// Samples kept from before the current frame.
const PAST: usize = LONG;
/// Samples needed from after it.
const AHEAD: usize = GRANULE;
/// The main data of a frame may begin this many bytes early.
const FARTHEST: usize = 511;
/// Bytes a decoder has to be able to hold for one frame: the size of the largest one.
const DECODER_ROOM: usize = 1440;

struct Channel {
    /// `PAST` samples, the current frame, then `AHEAD` samples.
    samples: Vec<f32>,
    filter: Polyphase,
    before: BandSamples,
    memory: Memory,
}

/// A frame whose main data is not complete yet.
struct Waiting {
    head: Vec<u8>,
    room: usize,
}

pub struct Encoder {
    tables: Tables,
    ear: Ear,
    powers: Powers,
    coder: Coder,
    channels: Vec<Channel>,
    onsets: Vec<Onsets>,
    rate: usize,
    bitrate: usize,
    /// Lines from here on are left out.
    limit: usize,
    /// Samples from the current frame on.
    filled: usize,
    started: bool,
    /// Whether the last granule used short blocks, and whether the coming one will.
    short: [bool; 2],
    long_edges: Vec<usize>,
    short_edges: Vec<usize>,
    /// Remainder of the frame length, which decides about padding.
    slack: usize,
    waiting: VecDeque<Waiting>,
    main: VecDeque<u8>,
    /// Bytes of main data that still fit in the frames so far.
    spare: usize,
    offset: f32,
    out: Vec<u8>,
}

fn edges(widths: &[u8], repeat: usize) -> Vec<usize> {
    let mut edges = vec![0];
    for width in widths {
        for _ in 0..repeat {
            edges.push(edges[edges.len() - 1] + usize::from(*width));
        }
    }
    edges
}

/// Highest frequency worth its bits, for the bitrate each channel gets.
fn highest(kbps_per_channel: usize) -> f64 {
    const STEPS: [(usize, f64); 11] = [
        (16, 5500.0),
        (20, 7000.0),
        (24, 8000.0),
        (32, 10500.0),
        (40, 13000.0),
        (48, 15000.0),
        (56, 15800.0),
        (64, 16500.0),
        (80, 17500.0),
        (96, 18600.0),
        (112, 19400.0),
    ];
    STEPS.iter().find(|(kbps, _)| kbps_per_channel <= *kbps).map_or(20_000.0, |(_, hertz)| *hertz)
}

impl Encoder {
    /// None when the format has no such rate, bitrate (in kbit/s) or number of channels.
    pub fn new(rate: u32, kbps: u32, channels: usize) -> Option<Self> {
        let rate_code = RATES.iter().position(|value| *value == rate)?;
        BITRATES.iter().find(|value| **value == kbps)?;
        if !(1..=2).contains(&channels) {
            return None;
        }
        let limit = highest(kbps as usize / channels) * 2.0 * GRANULE as f64 / f64::from(rate);
        Some(Self {
            tables: Tables::new(),
            ear: Ear::new(rate, &LONG_BANDS[rate_code], &SHORT_BANDS[rate_code]),
            powers: Powers::new(),
            coder: Coder::new(),
            channels: (0..channels)
                .map(|_| Channel {
                    samples: vec![0.0; PAST + FRAME + AHEAD],
                    filter: Polyphase::new(),
                    before: [[0.0; BANDS]; SLOTS],
                    memory: Memory::default(),
                })
                .collect(),
            onsets: (0..channels).map(|_| Onsets::new()).collect(),
            rate: rate as usize,
            bitrate: kbps as usize * 1000,
            limit: (limit as usize).min(GRANULE),
            filled: 0,
            started: false,
            short: [false; 2],
            long_edges: edges(&LONG_BANDS[rate_code], 1),
            short_edges: edges(&SHORT_BANDS[rate_code], 3),
            slack: 0,
            waiting: VecDeque::new(),
            main: VecDeque::new(),
            spare: 0,
            offset: 0.0,
            out: Vec::new(),
        })
    }

    /// Adds samples between -1 and 1; every slice holds one channel, all of the same length.
    pub fn push(&mut self, channels: &[&[f32]]) {
        let length = channels.iter().map(|channel| channel.len()).min().unwrap_or(0);
        let mut from = 0;
        while from < length {
            let count = (FRAME + AHEAD - self.filled).min(length - from);
            for (channel, samples) in self.channels.iter_mut().zip(channels) {
                let start = PAST + self.filled;
                for (kept, sample) in channel.samples[start..start + count].iter_mut().zip(&samples[from..from + count]) {
                    *kept = if sample.is_finite() { sample.clamp(-1.0, 1.0) } else { 0.0 };
                }
            }
            self.filled += count;
            from += count;
            if self.filled == FRAME + AHEAD {
                self.frame();
            }
        }
    }

    /// Completes the last frames. Returns how many samples of silence the sound got at its end, for `total` samples.
    pub fn finish(&mut self, total: usize) -> usize {
        let frames = (total + DELAY + DECODER_DELAY).div_ceil(FRAME);
        let silence = (frames * FRAME + AHEAD).saturating_sub(total);
        let zeros = vec![0.0; silence];
        let channels = vec![&zeros[..]; self.channels.len()];
        self.push(&channels);
        // Frames still waiting for main data get zeros.
        self.main.resize(self.main.len() + self.spare, 0);
        self.spare = 0;
        self.release();
        (frames * FRAME).saturating_sub(total + DELAY)
    }

    /// Finished bytes, always whole frames.
    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.out)
    }

    /// Whether granule `at` of the frame, or the one after the frame, contains a sudden start.
    fn starts(&mut self, at: usize) -> bool {
        let from = PAST + at * GRANULE - FILTER_DELAY - ONSET_LEAD;
        let mut found = false;
        for (onsets, channel) in self.onsets.iter_mut().zip(&self.channels) {
            found |= onsets.run(&channel.samples[from..from + GRANULE]);
        }
        found
    }

    fn items(&mut self, at: usize) -> Vec<Item> {
        let start = PAST + at * GRANULE;
        let coming = self.starts(at + 1);
        let [last, now] = self.short;
        self.short = [now, coming];
        let block = match (last, now, coming) {
            (_, true, _) => Block::Short,
            (true, false, true) => Block::Short,
            (true, false, false) => Block::Stop,
            (false, false, true) => Block::Start,
            (false, false, false) => Block::Long,
        };
        if block == Block::Short {
            self.short[0] = true;
        }
        let middle = start - FILTER_DELAY;
        let mut lines = Vec::new();
        let mut allowed = Vec::new();
        for channel in &mut self.channels {
            let samples = &channel.samples;
            let bands = channel.filter.run(&self.tables, &samples[start..start + GRANULE]);
            let mut spectrum = transform(&self.tables, &channel.before, &bands, block);
            channel.before = bands;
            let long = self.ear.long(&mut channel.memory, &samples[middle - LONG / 2..middle + LONG / 2], block == Block::Stop);
            if block == Block::Short {
                let limit = self.limit / 3;
                let mut sorted = [0.0; GRANULE];
                for (band, edge) in self.short_edges.windows(2).enumerate() {
                    let first = self.short_edges[band / 3 * 3] / 3;
                    for (offset, value) in sorted[edge[0]..edge[1]].iter_mut().enumerate() {
                        *value = if first + offset < limit { spectrum[3 * (first + offset) + band % 3] } else { 0.0 };
                    }
                }
                let windows: [[f32; 13]; 3] = core::array::from_fn(|window| {
                    self.ear.short(&core::array::from_fn(|band| {
                        let at = 3 * band + window;
                        sorted[self.short_edges[at]..self.short_edges[at + 1]].iter().map(|line| line * line).sum()
                    }))
                });
                lines.push(sorted);
                allowed.push((0..39).map(|band| windows[band % 3][band / 3]).collect::<Vec<f32>>());
            } else {
                spectrum[self.limit..].fill(0.0);
                lines.push(spectrum);
                allowed.push(long.to_vec());
            }
        }
        let regions = match block {
            Block::Long => Regions::Free,
            _ => Regions::Fixed(36),
        };
        let edges = if block == Block::Short { &self.short_edges } else { &self.long_edges };
        lines
            .into_iter()
            .zip(allowed)
            .map(|(lines, allowed)| Item::new(lines, edges.clone(), block, regions, allowed))
            .collect()
    }

    fn frame(&mut self) {
        if !self.started {
            self.started = true;
            self.short[1] = self.starts(0);
        }
        let mut items = self.items(0);
        items.extend(self.items(1));
        for channel in &mut self.channels {
            channel.samples.copy_within(FRAME.., 0);
        }
        self.filled = AHEAD;

        let mut middle = false;
        if self.channels.len() == 2 {
            let sides: Vec<Item> = items.as_chunks::<2>().0.iter().flat_map(|pair| Item::middle_and_side(&pair[0], &pair[1])).collect();
            let effort = |items: &[Item]| items.iter().map(Item::effort).sum::<f32>();
            if effort(&sides) < effort(&items) {
                items = sides;
                middle = true;
            }
        }

        let count = self.channels.len();
        let exact = FRAME / 8 * self.bitrate + self.slack;
        let size = exact / self.rate;
        self.slack = exact % self.rate;
        let padded = size > FRAME / 8 * self.bitrate / self.rate;
        let head = 4 + if count == 1 { 17 } else { 32 };
        let room = size - head;
        let begin = self.spare;
        self.spare += room;

        // Sound that is easy to code leaves bits for later; hard sound takes them.
        let most = FARTHEST.min(DECODER_ROOM.saturating_sub(room));
        let steady = (self.offset.round() as i32).clamp(FINEST, COARSEST);
        let first: Vec<Coded> = items.iter_mut().map(|item| item.code(&self.powers, &self.coder, steady)).collect();
        let wish = first.iter().map(Coded::bits).sum::<u32>() as usize;
        let low = (8 * self.spare).saturating_sub(8 * most);
        let high = 8 * room + 8 * begin * 7 / 10;
        let target = wish.max(8 * room * 9 / 10).min(high).max(low);
        let (coded, offset) = fit(&mut items, &self.powers, &self.coder, target as u32, steady, first);
        if wish > 8 * room / 4 {
            self.offset += (offset as f32 - self.offset) * 0.1;
        }

        let mut bits = Bits::default();
        self.header(&mut bits, padded, middle);
        self.side_info(&mut bits, begin, &items, &coded);
        bits.align();
        self.waiting.push_back(Waiting { head: bits.bytes, room });

        let mut bits = Bits::default();
        for (item, coded) in items.iter().zip(&coded) {
            let widths = FACTOR_BITS[usize::from(coded.steps.widths)];
            for (band, factor) in coded.steps.factors.iter().enumerate() {
                let width = if band < item.low_bands() { widths.0 } else { widths.1 };
                bits.put(u32::from(*factor), u32::from(width));
            }
            self.coder.write(&mut bits, &coded.values, |line| item.negative(line), &item.edges, item.regions, &coded.layout);
        }
        bits.align();
        self.spare -= bits.bytes.len();
        self.main.extend(bits.bytes);
        // What the next frame may not reach back to is lost.
        let extra = self.spare.saturating_sub(most);
        self.main.resize(self.main.len() + extra, 0);
        self.spare -= extra;
        self.release();
    }

    fn header(&self, bits: &mut Bits, padded: bool, middle: bool) {
        let code = |list: &[u32], value: usize| list.iter().position(|entry| *entry as usize == value).unwrap_or(0) as u32;
        bits.put(0xfffb, 16);
        bits.put(code(&BITRATES, self.bitrate / 1000) + 1, 4);
        bits.put(code(&RATES, self.rate), 2);
        bits.put(u32::from(padded), 1);
        bits.put(0, 1);
        bits.put(if self.channels.len() == 1 { 3 } else { 1 }, 2);
        bits.put(if middle { 2 } else { 0 }, 2);
        bits.put(0, 4);
    }

    fn side_info(&self, bits: &mut Bits, begin: usize, items: &[Item], coded: &[Coded]) {
        let count = self.channels.len();
        bits.put(begin as u32, 9);
        bits.put(0, if count == 1 { 5 } else { 3 });
        bits.put(0, 4 * count as u32);
        for (item, coded) in items.iter().zip(coded) {
            let (steps, layout) = (&coded.steps, &coded.layout);
            bits.put(coded.bits(), 12);
            bits.put(layout.pairs as u32, 9);
            bits.put(u32::from(steps.gain), 8);
            bits.put(u32::from(steps.widths), 4);
            bits.put(u32::from(item.block != Block::Long), 1);
            if item.block == Block::Long {
                for table in layout.tables {
                    bits.put(u32::from(table), 5);
                }
                bits.put(u32::from(layout.regions[0]), 4);
                bits.put(u32::from(layout.regions[1]), 3);
            } else {
                bits.put(item.block as u32, 2);
                bits.put(0, 1);
                for table in &layout.tables[..2] {
                    bits.put(u32::from(*table), 5);
                }
                for gain in steps.window_gain {
                    bits.put(u32::from(gain), 3);
                }
            }
            bits.put(u32::from(steps.boost), 1);
            bits.put(u32::from(steps.coarse), 1);
            bits.put(u32::from(layout.quad_table), 1);
        }
    }

    /// Hands out every frame whose main data is complete.
    fn release(&mut self) {
        while self.waiting.front().is_some_and(|frame| self.main.len() >= frame.room) {
            if let Some(frame) = self.waiting.pop_front() {
                self.out.extend(frame.head);
                self.out.extend(self.main.drain(..frame.room));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::decode::decode;
    use super::*;

    fn encode(rate: u32, kbps: u32, channels: &[Vec<f32>], step: usize) -> (Vec<u8>, usize) {
        let mut encoder = Encoder::new(rate, kbps, channels.len()).expect("supported");
        let mut file = Vec::new();
        let length = channels[0].len();
        for from in (0..length).step_by(step) {
            let parts: Vec<&[f32]> = channels.iter().map(|channel| &channel[from..(from + step).min(length)]).collect();
            encoder.push(&parts);
            file.extend(encoder.take());
        }
        let padding = encoder.finish(length);
        file.extend(encoder.take());
        (file, padding)
    }

    fn noise(seed: u32) -> impl FnMut() -> f32 {
        let mut state = seed;
        move || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 16) as f32 / 32768.0 - 1.0
        }
    }

    /// A chord, a little noise and a clap now and then.
    fn music(rate: u32, length: usize, seed: u32) -> Vec<f32> {
        let mut random = noise(seed);
        (0..length)
            .map(|at| {
                let time = at as f32 / rate as f32;
                let chord: f32 = [220.0, 277.2, 329.6, 880.0].iter().map(|note| (note * time * std::f32::consts::TAU + seed as f32).sin()).sum();
                let clap = (-((at % 9000) as f32) / 150.0).exp();
                chord * 0.12 + random() * (0.01 + 0.4 * clap)
            })
            .collect()
    }

    fn likeness(sound: &[f32], decoded: &[f32]) -> f64 {
        let decoded = &decoded[DELAY + DECODER_DELAY..];
        let (mut signal, mut error) = (0.0, 1e-9);
        for (a, b) in sound.iter().zip(decoded) {
            signal += f64::from(*a).powi(2);
            error += f64::from(a - b).powi(2);
        }
        10.0 * (signal / error).log10()
    }

    #[test]
    fn files_decode_to_the_same_sound() {
        for rate in RATES {
            for (kbps, count, least) in [(64, 1, 12.0), (128, 2, 12.0), (320, 2, 20.0), (320, 1, 20.0), (32, 2, 1.0)] {
                let length = 30_011;
                let sound: Vec<Vec<f32>> = (0..count).map(|channel| music(rate, length, 5 + channel)).collect();
                let (file, padding) = encode(rate, kbps, &sound, 1000);
                let decoded = decode(&file);
                assert_eq!(decoded.frames * FRAME, DELAY + length + padding);
                assert!(padding >= DECODER_DELAY);
                for (sound, decoded) in sound.iter().zip(&decoded.channels) {
                    let found = likeness(sound, decoded);
                    assert!(found > least, "{rate} Hz {kbps} kbit/s {count} channels: {found} dB");
                }
                assert!(decoded.blocks.contains(&Block::Short) && decoded.blocks.contains(&Block::Long));
            }
        }
    }

    #[test]
    fn keeps_the_bitrate() {
        let sound = vec![music(44_100, 441_000, 1), music(44_100, 441_000, 2)];
        let (file, _) = encode(44_100, 192, &sound, 4096);
        let frames = (441_000 + DELAY + DECODER_DELAY).div_ceil(FRAME);
        let expected = frames * FRAME * 192_000 / 8 / 44_100;
        assert!(file.len().abs_diff(expected) <= 1, "{} {expected}", file.len());
    }

    #[test]
    fn shares_what_both_channels_have_in_common() {
        let sound = music(44_100, 60_000, 3);
        let (file, _) = encode(44_100, 128, &[sound.clone(), sound.clone()], 60_000);
        let decoded = decode(&file);
        assert!(decoded.middle * 10 > decoded.frames * 9);
        assert!(likeness(&sound, &decoded.channels[0]) > 15.0);
        let apart = vec![sound, vec![0.0; 60_000]];
        let decoded = decode(&encode(44_100, 128, &apart, 60_000).0);
        assert_eq!(decoded.middle, 0);
        assert!(decoded.channels[1].iter().all(|value| value.abs() < 1e-3));
    }

    #[test]
    fn survives_extreme_sound() {
        let mut random = noise(9);
        let length = 20_000;
        let sounds: [Vec<f32>; 6] = [
            vec![0.0; length],
            (0..length).map(|_| random()).collect(),
            (0..length).map(|at| if at / 50 % 2 == 0 { 1.0 } else { -1.0 }).collect(),
            (0..length).map(|at| if at % 2 == 0 { 9.0 } else { -9.0 }).collect(),
            (0..length).map(|at| if at % 700 == 0 { f32::NAN } else { 1e-6 }).collect(),
            (0..length).map(|at| if at == 7000 { 1.0 } else { 0.0 }).collect(),
        ];
        for sound in &sounds {
            for kbps in [32, 128, 320] {
                let decoded = decode(&encode(48_000, kbps, &[sound.clone(), sounds[1].clone()], 777).0);
                assert!(decoded.channels.iter().flatten().all(|value| value.is_finite() && value.abs() < 3.0));
            }
        }
        for length in [0, 1, 95, 96, 1152] {
            let (file, padding) = encode(44_100, 96, &[vec![0.5; length]], 5000);
            assert_eq!(decode(&file).frames * FRAME, DELAY + length + padding);
        }
    }

    #[test]
    fn refuses_what_the_format_lacks() {
        assert!(Encoder::new(22_050, 128, 2).is_none());
        assert!(Encoder::new(44_100, 100, 2).is_none());
        assert!(Encoder::new(44_100, 128, 0).is_none());
        assert!(Encoder::new(44_100, 128, 3).is_none());
    }
}
