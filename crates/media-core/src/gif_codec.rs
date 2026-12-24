//! GIF89a decoding (LZW, interlace, disposal, transparency) and LZW encoding.
//!
//! `GifPlayer` yields fully composed frames, so callers never deal with partial frames.
//! Damaged image data keeps whatever was decoded before the damage, the same way browsers do.

use crate::gif::Reader;

/// Limits the canvas and every single frame; a tiny file can otherwise ask for gigabytes.
pub const MAX_PIXELS: usize = 10_000_000;
const MAX_CODES: usize = 4096;

pub type Rgba = [u8; 4];
pub const CLEAR: Rgba = [0; 4];

#[derive(Clone, Copy, Default)]
struct Rect {
    left: usize,
    top: usize,
    width: usize,
    height: usize,
}

#[derive(Default)]
struct Control {
    delay: u16,
    disposal: u8,
    transparent: Option<u8>,
}

#[derive(Clone)]
enum Disposal {
    Keep,
    Clear(Rect),
    Restore(Vec<Rgba>),
}

/// Cloning saves the place, so playback can continue from there again.
#[derive(Clone)]
pub struct GifPlayer<'a> {
    reader: Reader<'a>,
    pub width: usize,
    pub height: usize,
    /// Value of the NETSCAPE loop extension: `Some(0)` repeats forever, `None` plays once.
    pub loops: Option<u16>,
    pub canvas: Vec<Rgba>,
    global_colors: &'a [u8],
    pending: Disposal,
    indices: Vec<u8>,
    decoder: LzwDecoder,
}

impl<'a> GifPlayer<'a> {
    pub fn new(input: &'a [u8]) -> Option<Self> {
        let mut reader = Reader { remaining: input };
        let header = reader.take(13)?;
        if !matches!(&header[..6], b"GIF87a" | b"GIF89a") {
            return None;
        }
        let width = usize::from(u16::from_le_bytes([header[6], header[7]]));
        let height = usize::from(u16::from_le_bytes([header[8], header[9]]));
        if width == 0 || height == 0 || width * height > MAX_PIXELS {
            return None;
        }
        let global_colors = reader.table(header[10])?;
        Some(GifPlayer {
            reader,
            width,
            height,
            loops: None,
            canvas: vec![CLEAR; width * height],
            global_colors,
            pending: Disposal::Keep,
            indices: Vec::new(),
            decoder: LzwDecoder::new(),
        })
    }

    /// Draws the next frame onto `canvas` and returns how long it stays, in hundredths of a second.
    /// Returns `None` at the trailer, at the end of the data, or when the structure is broken.
    pub fn next_frame(&mut self) -> Option<u32> {
        match core::mem::replace(&mut self.pending, Disposal::Keep) {
            Disposal::Keep => {}
            Disposal::Clear(rect) => self.clear(rect),
            Disposal::Restore(saved) => self.canvas = saved,
        }
        let mut control = Control::default();
        loop {
            match self.reader.byte()? {
                0x2c => return self.draw(&control),
                0x21 => {
                    let label = self.reader.byte()?;
                    let payload = self.reader.sub_blocks()?;
                    match (label, payload) {
                        (0xf9, [4, flags, low, high, transparent, ..]) => {
                            control = Control {
                                delay: u16::from_le_bytes([*low, *high]),
                                disposal: (flags >> 2) & 7,
                                transparent: (flags & 1 == 1).then_some(*transparent),
                            };
                        }
                        (0xff, [11, app @ .., _]) if app.starts_with(b"NETSCAPE2.0\x03\x01") => {
                            if let [low, high, ..] = app[13..] {
                                self.loops = Some(u16::from_le_bytes([low, high]));
                            }
                        }
                        _ => {}
                    }
                }
                _ => return None,
            }
        }
    }

    fn draw(&mut self, control: &Control) -> Option<u32> {
        let descriptor = self.reader.take(9)?;
        let word = |at: usize| usize::from(u16::from_le_bytes([descriptor[at], descriptor[at + 1]]));
        let rect = Rect { left: word(0), top: word(2), width: word(4), height: word(6) };
        let local_colors = self.reader.table(descriptor[8])?;
        let colors = if descriptor[8] & 0x80 != 0 { local_colors } else { self.global_colors };
        let code_size = self.reader.byte()?;
        let data = self.reader.sub_blocks()?;
        let pixels = rect.width * rect.height;
        if pixels > MAX_PIXELS || !(1..=8).contains(&code_size) {
            return None;
        }

        self.pending = match control.disposal {
            2 => Disposal::Clear(rect),
            3 => Disposal::Restore(self.canvas.clone()),
            _ => Disposal::Keep,
        };

        self.decoder.decode(data, code_size, pixels, &mut self.indices);
        let interlaced = descriptor[8] & 0x40 != 0;
        for (row, line) in self.indices.chunks(rect.width.max(1)).enumerate() {
            let y = rect.top + if interlaced { interlaced_row(row, rect.height) } else { row };
            if y >= self.height {
                continue;
            }
            for (x, &index) in (rect.left..self.width).zip(line) {
                if control.transparent == Some(index) {
                    continue;
                }
                let at = usize::from(index) * 3;
                if let Some(&[r, g, b]) = colors.get(at..at + 3) {
                    self.canvas[y * self.width + x] = [r, g, b, 255];
                }
            }
        }
        // Browsers slow delays of 0 and 0.01 s down to 0.1 s; write what viewers actually see.
        Some(if control.delay < 2 { 10 } else { u32::from(control.delay) })
    }

    fn clear(&mut self, rect: Rect) {
        let right = (rect.left + rect.width).min(self.width);
        for y in rect.top..(rect.top + rect.height).min(self.height) {
            if rect.left < right {
                self.canvas[y * self.width + rect.left..y * self.width + right].fill(CLEAR);
            }
        }
    }
}

/// Interlaced images store every 8th row, then the rows between them in three more passes.
fn interlaced_row(stored: usize, height: usize) -> usize {
    let mut row = stored;
    for (first, step) in [(0, 8), (4, 8), (2, 4), (1, 2)] {
        let rows = height.saturating_sub(first).div_ceil(step);
        if row < rows {
            return first + row * step;
        }
        row -= rows;
    }
    height
}

#[derive(Clone)]
struct LzwDecoder {
    prefix: Vec<u16>,
    suffix: Vec<u8>,
    length: Vec<u16>,
}

struct CodeReader<'a> {
    blocks: &'a [u8],
    left_in_block: usize,
    buffer: u32,
    bits: u32,
}

impl CodeReader<'_> {
    fn code(&mut self, size: u32) -> Option<usize> {
        while self.bits < size {
            if self.left_in_block == 0 {
                let (&length, rest) = self.blocks.split_first()?;
                if length == 0 {
                    return None;
                }
                self.left_in_block = usize::from(length);
                self.blocks = rest;
            }
            let (&byte, rest) = self.blocks.split_first()?;
            self.blocks = rest;
            self.left_in_block -= 1;
            self.buffer |= u32::from(byte) << self.bits;
            self.bits += 8;
        }
        let code = self.buffer & ((1 << size) - 1);
        self.buffer >>= size;
        self.bits -= size;
        Some(code as usize)
    }
}

impl LzwDecoder {
    fn new() -> Self {
        LzwDecoder { prefix: vec![0; MAX_CODES], suffix: vec![0; MAX_CODES], length: vec![0; MAX_CODES] }
    }

    /// Fills `out` with at most `limit` indices and stops quietly at damaged data.
    fn decode(&mut self, blocks: &[u8], code_size: u8, limit: usize, out: &mut Vec<u8>) {
        out.clear();
        let clear = 1usize << code_size;
        let end = clear + 1;
        for code in 0..clear {
            self.suffix[code] = code as u8;
            self.length[code] = 1;
        }
        let mut reader = CodeReader { blocks, left_in_block: 0, buffer: 0, bits: 0 };
        let mut next = clear + 2;
        let mut size = u32::from(code_size) + 1;
        let mut previous: Option<usize> = None;

        while out.len() < limit {
            let Some(code) = reader.code(size) else { break };
            if code == clear {
                next = clear + 2;
                size = u32::from(code_size) + 1;
                previous = None;
                continue;
            }
            if code == end || code > next {
                break;
            }
            let Some(before) = previous else {
                if code >= clear {
                    break;
                }
                out.push(code as u8);
                previous = Some(code);
                continue;
            };
            let known = code < next;
            let source = if known { code } else { before };
            let start = out.len();
            out.resize(start + usize::from(self.length[source]), 0);
            let mut cursor = source;
            for slot in out[start..].iter_mut().rev() {
                *slot = self.suffix[cursor];
                cursor = usize::from(self.prefix[cursor]);
            }
            let first = out[start];
            if !known {
                out.push(first);
            }
            if next < MAX_CODES {
                self.prefix[next] = before as u16;
                self.suffix[next] = first;
                self.length[next] = self.length[before] + 1;
                next += 1;
                if next == 1 << size && size < 12 {
                    size += 1;
                }
            }
            previous = Some(code);
        }
        out.truncate(limit);
    }
}

const TABLE_SLOTS: usize = 1 << 14;

/// Reusable LZW dictionary. Entries carry a generation number, so a reset does not touch the table.
pub struct LzwEncoder {
    keys: Vec<u32>,
    codes: Vec<u16>,
    generations: Vec<u32>,
    generation: u32,
}

struct CodeWriter<'a> {
    out: &'a mut Vec<u8>,
    block_start: usize,
    buffer: u32,
    bits: u32,
}

impl CodeWriter<'_> {
    fn byte(&mut self, byte: u8) {
        if self.out.len() - self.block_start == 256 {
            self.out[self.block_start] = 255;
            self.block_start = self.out.len();
            self.out.push(0);
        }
        self.out.push(byte);
    }

    fn code(&mut self, code: usize, size: u32) {
        self.buffer |= (code as u32) << self.bits;
        self.bits += size;
        while self.bits >= 8 {
            self.byte(self.buffer as u8);
            self.buffer >>= 8;
            self.bits -= 8;
        }
    }

    fn finish(mut self) {
        if self.bits > 0 {
            self.byte(self.buffer as u8);
        }
        self.out[self.block_start] = (self.out.len() - self.block_start - 1) as u8;
        self.out.push(0);
    }
}

impl LzwEncoder {
    pub fn new() -> Self {
        LzwEncoder { keys: vec![0; TABLE_SLOTS], codes: vec![0; TABLE_SLOTS], generations: vec![0; TABLE_SLOTS], generation: 0 }
    }

    /// Finds the code for `key`, or the slot where it belongs.
    fn find(&self, key: u32) -> Result<usize, usize> {
        let mut slot = (key.wrapping_mul(0x9e37_79b1) >> 18) as usize;
        loop {
            if self.generations[slot] != self.generation {
                return Err(slot);
            }
            if self.keys[slot] == key {
                return Ok(usize::from(self.codes[slot]));
            }
            slot = (slot + 1) % TABLE_SLOTS;
        }
    }

    /// Appends the code size, the data sub-blocks and the terminator. `indices` must not be empty.
    pub fn encode(&mut self, indices: &[u8], code_size: u8, out: &mut Vec<u8>) {
        let clear = 1usize << code_size;
        let start_size = u32::from(code_size) + 1;
        out.push(code_size);
        let block_start = out.len();
        out.push(0);
        let mut writer = CodeWriter { out, block_start, buffer: 0, bits: 0 };
        let mut next = clear + 2;
        let mut size = start_size;
        self.generation += 1;
        writer.code(clear, size);

        let mut current = usize::from(indices[0]);
        for &index in &indices[1..] {
            let key = (current as u32) << 8 | u32::from(index);
            match self.find(key) {
                Ok(code) => current = code,
                Err(slot) => {
                    writer.code(current, size);
                    if next == MAX_CODES {
                        writer.code(clear, size);
                        self.generation += 1;
                        next = clear + 2;
                        size = start_size;
                    } else {
                        self.keys[slot] = key;
                        self.codes[slot] = next as u16;
                        self.generations[slot] = self.generation;
                        if next == 1 << size {
                            size += 1;
                        }
                        next += 1;
                    }
                    current = usize::from(index);
                }
            }
        }
        writer.code(current, size);
        // The decoder adds one more entry for the last code, which can widen the end code.
        if next == 1 << size && size < 12 {
            size += 1;
        }
        writer.code(clear + 1, size);
        writer.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(length: usize, colors: u32) -> Vec<u8> {
        let mut state = 0x1234_5678u32;
        (0..length)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state % colors) as u8
            })
            .collect()
    }

    fn round_trip(indices: &[u8], code_size: u8) -> Vec<u8> {
        let mut data = Vec::new();
        LzwEncoder::new().encode(indices, code_size, &mut data);
        assert_eq!(data[0], code_size);
        let mut reader = Reader { remaining: &data[1..] };
        let blocks = reader.sub_blocks().expect("terminated sub-blocks");
        assert!(reader.remaining.is_empty());
        let mut out = Vec::new();
        LzwDecoder::new().decode(blocks, code_size, indices.len() + 10, &mut out);
        out
    }

    #[test]
    fn lzw_round_trips_noise_runs_and_every_short_length() {
        for (code_size, colors) in [(2, 4), (4, 16), (8, 256)] {
            // Lengths around code-size changes and dictionary resets are where encoders usually break.
            let source = noise(12_000, colors);
            for length in (1..600).chain([4090, 4096, 4100, 8190, 12_000]) {
                assert_eq!(round_trip(&source[..length], code_size), &source[..length], "{code_size} bits, {length}");
            }
            let runs: Vec<u8> = (0..50_000).map(|i| ((i / 977) % colors as usize) as u8).collect();
            assert_eq!(round_trip(&runs, code_size), runs);
        }
    }

    #[test]
    fn decoder_survives_damaged_data() {
        let source = noise(3000, 256);
        let mut data = Vec::new();
        LzwEncoder::new().encode(&source, 8, &mut data);
        let mut decoder = LzwDecoder::new();
        let mut out = Vec::new();
        for end in 1..data.len() {
            decoder.decode(&data[1..end], 8, source.len(), &mut out);
            assert!(source.starts_with(&out));
        }
        for at in 1..data.len() {
            data[at] ^= 0x5a;
            decoder.decode(&data[1..], 8, source.len(), &mut out);
            assert!(out.len() <= source.len());
            data[at] ^= 0x5a;
        }
    }

    #[test]
    fn interlaced_rows_cover_every_line_once() {
        for height in 1..40 {
            let mut rows: Vec<usize> = (0..height).map(|row| interlaced_row(row, height)).collect();
            rows.sort_unstable();
            assert_eq!(rows, (0..height).collect::<Vec<_>>());
        }
    }

    /// 2×1 canvas with red, green and blue; one byte of LZW data per frame.
    fn gif(frames: &[(&[u8], u8, &[u8])]) -> Vec<u8> {
        let mut out = b"GIF89a\x02\x00\x01\x00\x81\x00\x00\xff\x00\x00\x00\xff\x00\x00\x00\xff\x00\x00\x00".to_vec();
        for (rect, flags, indices) in frames {
            out.extend_from_slice(&[0x21, 0xf9, 4, *flags, 5, 0, 3, 0, 0x2c]);
            for value in *rect {
                out.extend_from_slice(&[*value, 0]);
            }
            out.push(0);
            LzwEncoder::new().encode(indices, 2, &mut out);
        }
        out.push(0x3b);
        out
    }

    #[test]
    fn applies_transparency_and_disposal() {
        let (red, green, blue) = ([255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]);
        let source = gif(&[
            (&[0, 0, 2, 1], 0b0000_0101, &[0, 1]), // keep
            (&[0, 0, 2, 1], 0b0000_1101, &[3, 2]), // restore previous, first pixel transparent
            (&[1, 0, 1, 1], 0b0000_1001, &[2]),    // clear its own area afterwards
            (&[0, 0, 1, 1], 0b0000_0101, &[2]),
        ]);
        let mut player = GifPlayer::new(&source).unwrap();
        for expected in [[red, green], [red, blue], [red, blue], [blue, CLEAR]] {
            assert_eq!(player.next_frame(), Some(5));
            assert_eq!(player.canvas, expected);
        }
        assert_eq!(player.next_frame(), None);
    }

    #[test]
    fn frames_outside_the_canvas_are_clipped() {
        let source = gif(&[(&[1, 0, 5, 3], 4, &[1; 15]), (&[9, 9, 2, 1], 8, &[0, 0]), (&[0, 0, 1, 1], 4, &[0])]);
        let mut player = GifPlayer::new(&source).unwrap();
        while player.next_frame().is_some() {}
        assert_eq!(player.canvas, [[255, 0, 0, 255], [0, 255, 0, 255]]);
    }

    #[test]
    fn rejects_oversized_canvases_and_frames() {
        let mut source = gif(&[(&[0, 0, 1, 1], 0, &[0])]);
        let frame_width = source.iter().position(|&b| b == 0x2c).unwrap() + 5;
        source[frame_width..frame_width + 4].fill(0xff);
        assert_eq!(GifPlayer::new(&source).unwrap().next_frame(), None);
        source[6..10].fill(0xff);
        assert!(GifPlayer::new(&source).is_none());
    }
}
