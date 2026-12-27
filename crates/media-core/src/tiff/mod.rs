//! Reads TIFF files: scans, faxes and pictures from photo editors, which browsers cannot open.
//!
//! Written from the TIFF 6.0 specification and its published supplements.

mod ccitt;
mod unpack;

use crate::exif::{read_u16, read_u32};
use ccitt::Scheme;
use std::borrow::Cow;

/// A file with more pages than this is damaged, or not something people scan.
const MAX_PAGES: usize = 1000;
const MAX_PIXELS: u64 = 100_000_000;
/// Unpacked size of a page.
const MAX_BYTES: u64 = 800_000_000;

/// Why a page cannot be shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    Damaged,
    TooLarge,
    /// A compression method that is not supported.
    Packing,
    /// A kind of colour that is not supported.
    Colours,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Packing {
    None,
    Fax { scheme: Scheme, mixed: bool },
    Lzw,
    Jpeg,
    Deflate,
    PackBits,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Colours {
    /// Zero is white.
    Inverted,
    Gray,
    Rgb,
    Palette,
    Cmyk,
    /// Only inside JPEG data, which the browser converts.
    YCbCr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Alpha {
    None,
    Straight,
    /// The colours have been multiplied by it already.
    Applied,
}

/// The parts a page is cut into: strips across the whole width, or tiles.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Pieces {
    width: usize,
    height: usize,
    /// Start and length in the file.
    places: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    pub width: usize,
    pub height: usize,
    /// How to turn the picture, numbered as in EXIF.
    pub orientation: u16,
    /// How many times taller than stored the picture should be shown; faxes have fewer rows than columns per inch.
    pub stretch: f64,
    /// Where the colour profile is in the file.
    pub profile: Option<(usize, usize)>,
    little: bool,
    bits: usize,
    samples: usize,
    packing: Packing,
    colours: Colours,
    alpha: Alpha,
    /// Each colour is stored apart from the others.
    planar: bool,
    /// Samples are stored as the difference from the one to the left.
    differences: bool,
    /// The first pixel is in the lowest bit.
    low_first: bool,
    palette: Vec<u16>,
    jpeg_tables: Option<(usize, usize)>,
    pieces: Pieces,
}

struct Directory<'a> {
    data: &'a [u8],
    little: bool,
    /// Tag, type, number of values and where they are.
    entries: Vec<(u16, u16, usize, usize)>,
}

impl<'a> Directory<'a> {
    /// The directory at `at`, and where the next one is.
    fn read(data: &'a [u8], little: bool, at: usize) -> Option<(Self, usize)> {
        let count = usize::from(read_u16(data, at, little)?);
        let end = at + 2 + count * 12;
        let entries = (at + 2..end)
            .step_by(12)
            .map_while(|entry| {
                let kind = read_u16(data, entry + 2, little)?;
                let count = read_u32(data, entry + 4, little)? as usize;
                let size = match kind {
                    1 | 2 | 6 | 7 => 1,
                    3 | 8 => 2,
                    4 | 9 | 11 | 13 => 4,
                    _ => 8,
                };
                let inside = count.checked_mul(size)? <= 4;
                let place = if inside { entry + 8 } else { read_u32(data, entry + 8, little)? as usize };
                Some((read_u16(data, entry, little)?, kind, count, place))
            })
            .collect();
        let next = read_u32(data, end, little).unwrap_or(0) as usize;
        Some((Self { data, little, entries }, next))
    }

    fn find(&self, tag: u16) -> Option<(u16, usize, usize)> {
        self.entries.iter().find(|entry| entry.0 == tag).map(|&(_, kind, count, at)| (kind, count, at))
    }

    fn numbers(&self, tag: u16) -> Vec<usize> {
        let Some((kind, count, at)) = self.find(tag) else {
            return Vec::new();
        };
        (0..count)
            .map_while(|index| match kind {
                1 | 7 => self.data.get(at + index).map(|&byte| usize::from(byte)),
                3 => read_u16(self.data, at + index * 2, self.little).map(usize::from),
                4 | 13 => read_u32(self.data, at + index * 4, self.little).map(|value| value as usize),
                _ => None,
            })
            .collect()
    }

    fn number(&self, tag: u16, missing: usize) -> usize {
        self.numbers(tag).first().copied().unwrap_or(missing)
    }

    fn fraction(&self, tag: u16) -> Option<f64> {
        let (_, _, at) = self.find(tag).filter(|&(kind, count, _)| kind == 5 && count > 0)?;
        let part = |at| read_u32(self.data, at, self.little).map(f64::from);
        Some(part(at)? / part(at + 4)?).filter(|value| value.is_finite() && *value > 0.0)
    }

    /// Where the bytes of a value are, when all of them are there.
    fn place(&self, tag: u16) -> Option<(usize, usize)> {
        let (_, count, at) = self.find(tag)?;
        (count > 0 && at.checked_add(count)? <= self.data.len()).then_some((at, count))
    }
}

pub fn is_tiff(data: &[u8]) -> bool {
    matches!(data.get(..4), Some(b"II*\0" | b"MM\0*"))
}

/// Size of the first page as it is stored. Works on files whose pictures cannot be shown.
pub fn read_size(data: &[u8]) -> Option<(u32, u32)> {
    let little = data.first() == Some(&b'I');
    let (first, _) = Directory::read(data, little, read_u32(data, 4, little)? as usize)?;
    Some((first.number(256, 0) as u32, first.number(257, 0) as u32)).filter(|&(width, height)| width > 0 && height > 0)
}

/// The pages in reading order. Thumbnails and masks are left out.
pub fn read_pages(data: &[u8]) -> Vec<Result<Page, Problem>> {
    let little = data.first() == Some(&b'I');
    let mut pages = Vec::new();
    let mut seen = Vec::new();
    let mut at = if is_tiff(data) { read_u32(data, 4, little).unwrap_or(0) as usize } else { 0 };
    while at != 0 && !seen.contains(&at) && pages.len() < MAX_PAGES {
        seen.push(at);
        let Some((directory, next)) = Directory::read(data, little, at) else { break };
        let extra = directory.number(254, 0) & 0b101 != 0;
        if !extra && directory.find(256).is_some() {
            pages.push(read_page(&directory));
        }
        at = next;
    }
    pages
}

fn read_page(directory: &Directory) -> Result<Page, Problem> {
    let (width, height) = (directory.number(256, 0), directory.number(257, 0));
    if width == 0 || height == 0 {
        return Err(Problem::Damaged);
    }
    let options = directory.number(292, 0);
    let packing = match directory.number(259, 1) {
        1 => Packing::None,
        2 => Packing::Fax { scheme: Scheme::Rle, mixed: false },
        3 => Packing::Fax { scheme: Scheme::Group3, mixed: options & 1 == 1 },
        4 => Packing::Fax { scheme: Scheme::Group4, mixed: false },
        5 => Packing::Lzw,
        7 => Packing::Jpeg,
        8 | 32946 => Packing::Deflate,
        32773 => Packing::PackBits,
        _ => return Err(Problem::Packing),
    };

    let samples = directory.number(277, 1);
    let depths = directory.numbers(258);
    let bits = depths.first().copied().unwrap_or(1);
    let colours = match directory.number(262, usize::from(samples >= 3) * 2) {
        0 => Colours::Inverted,
        1 => Colours::Gray,
        2 => Colours::Rgb,
        3 => Colours::Palette,
        5 => Colours::Cmyk,
        6 => Colours::YCbCr,
        _ => return Err(Problem::Colours),
    };
    let needed = match colours {
        Colours::Inverted | Colours::Gray | Colours::Palette => 1,
        Colours::Rgb | Colours::YCbCr => 3,
        Colours::Cmyk => 4,
    };
    let planar = directory.number(284, 1) == 2 && samples > 1;
    let whole_numbers = directory.numbers(339).iter().all(|&kind| kind == 1 || kind == 4);
    let palette: Vec<u16> = directory.numbers(320).iter().map(|&value| value as u16).collect();
    let usual = matches!(bits, 1 | 2 | 4 | 8 | 16 | 32) && depths.iter().all(|&depth| depth == bits) && whole_numbers && (needed..=16).contains(&samples);
    let fits = match (packing, colours) {
        (Packing::Jpeg, _) => bits == 8 && !planar && samples == needed && !matches!(colours, Colours::Cmyk | Colours::Palette | Colours::Inverted),
        (_, Colours::YCbCr) => false,
        (_, Colours::Palette) => bits <= 8 && palette.len() >= 3 << bits,
        (Packing::Fax { .. }, _) => bits == 1 && samples == 1,
        _ => true,
    };
    if !usual || !fits {
        return Err(Problem::Colours);
    }

    let pieces = read_pieces(directory, width, height, if planar { samples } else { 1 }).ok_or(Problem::Damaged)?;
    // A tile may be larger than the page.
    let pixels = (width as u64 * height as u64).max(pieces.width as u64 * pieces.height as u64);
    if pixels > MAX_PIXELS || pixels * (samples * bits) as u64 / 8 > MAX_BYTES {
        return Err(Problem::TooLarge);
    }

    let across = directory.fraction(282);
    let down = directory.fraction(283);
    let stretch = across.zip(down).map(|(across, down)| across / down).filter(|ratio| (0.25..=4.0).contains(ratio) && !(0.9..=1.1).contains(ratio)).unwrap_or(1.0);
    Ok(Page {
        width,
        height,
        orientation: Some(directory.number(274, 1)).filter(|turn| (1..=8).contains(turn)).unwrap_or(1) as u16,
        stretch,
        profile: directory.place(34675),
        little: directory.little,
        bits,
        samples,
        packing,
        colours,
        alpha: match directory.numbers(338).first() {
            Some(1) if samples > needed => Alpha::Applied,
            Some(2) if samples > needed => Alpha::Straight,
            _ => Alpha::None,
        },
        planar,
        differences: directory.number(317, 1) == 2 && matches!(packing, Packing::Lzw | Packing::Deflate),
        low_first: directory.number(266, 1) == 2 && packing != Packing::Jpeg,
        palette,
        jpeg_tables: directory.place(347),
        pieces,
    })
}

fn read_pieces(directory: &Directory, width: usize, height: usize, planes: usize) -> Option<Pieces> {
    let tiled = directory.find(322).is_some();
    let (piece_width, piece_height) = if tiled {
        (directory.number(322, 0), directory.number(323, 0))
    } else {
        (width, directory.number(278, height).min(height))
    };
    if piece_width == 0 || piece_height == 0 {
        return None;
    }
    let starts = directory.numbers(if tiled { 324 } else { 273 });
    let count = width.div_ceil(piece_width).checked_mul(height.div_ceil(piece_height))?.checked_mul(planes)?;
    let lengths = directory.numbers(if tiled { 325 } else { 279 });
    let size = directory.data.len();
    if starts.len() < count || starts[..count].iter().any(|&start| start >= size) {
        return None;
    }
    let places = (0..count).map(|index| (starts[index], lengths.get(index).copied().filter(|&length| length > 0).unwrap_or(size).min(size - starts[index])));
    Some(Pieces { width: piece_width, height: piece_height, places: places.collect() })
}

impl Page {
    /// The page is made of JPEG files; see [`Page::jpeg`].
    pub fn jpeg_count(&self) -> usize {
        if self.packing == Packing::Jpeg { self.pieces.places.len() } else { 0 }
    }

    /// Width and height of the parts it is cut into, which go from left to right and then down.
    pub fn piece_size(&self) -> (usize, usize) {
        (self.pieces.width, self.pieces.height)
    }

    /// Made for printing presses, so the colours are only an approximation.
    pub fn is_cmyk(&self) -> bool {
        self.colours == Colours::Cmyk
    }

    /// The four bytes of a pixel are cyan, magenta, yellow and black, for the caller to convert with a colour profile.
    pub fn gives_inks(&self) -> bool {
        self.is_cmyk() && self.alpha == Alpha::None
    }

    fn corner(&self, index: usize) -> (usize, usize) {
        let across = self.width.div_ceil(self.pieces.width);
        (index % across * self.pieces.width, index / across * self.pieces.height)
    }

    /// A piece as a complete JPEG file: the tables they share are kept apart in a TIFF.
    pub fn jpeg(&self, data: &[u8], index: usize) -> Option<Vec<u8>> {
        const START: [u8; 2] = [0xff, 0xd8];
        let bytes = |(start, length): (usize, usize)| data.get(start..start + length);
        let body = bytes(*self.pieces.places.get(index)?)?.strip_prefix(&START)?;
        let mut file = START.to_vec();
        if self.samples == 3 {
            // Says whether the three colours are RGB or have been converted, as decoders cannot tell.
            file.extend_from_slice(b"\xff\xee\x00\x0eAdobe\0\x64\0\0\0\0");
            file.push(u8::from(self.colours == Colours::YCbCr));
        }
        if let Some(tables) = self.jpeg_tables.and_then(bytes) {
            file.extend_from_slice(tables.strip_prefix(&START)?.strip_suffix(&[0xff, 0xd9])?);
        }
        file.extend_from_slice(body);
        Some(file)
    }

    /// Four bytes per pixel: red, green, blue and how opaque it is, or the inks; see `gives_inks`.
    pub fn pixels(&self, data: &[u8]) -> Vec<u8> {
        let mut output = vec![0u8; self.width * self.height * 4];
        let count = self.pieces.places.len() / if self.planar { self.samples } else { 1 };
        for index in 0..count {
            let (x, y) = self.corner(index);
            let rows = self.pieces.height.min(self.height - y);
            let shown = self.pieces.width.min(self.width - x);
            let samples = self.samples_of(data, index, count, rows);
            let lines = samples.chunks_exact(self.pieces.width * self.samples);
            for (line, target) in lines.zip(output.chunks_exact_mut(self.width * 4).skip(y)) {
                self.paint(&line[..shown * self.samples], &mut target[x * 4..(x + shown) * 4]);
            }
        }
        output
    }

    /// The samples of one piece, a byte each, with the colours of a pixel next to each other.
    fn samples_of(&self, data: &[u8], index: usize, count: usize, rows: usize) -> Vec<u8> {
        if !self.planar {
            return self.plane(data, index, self.samples, rows);
        }
        let mut output = vec![0u8; self.pieces.width * self.samples * rows];
        for sample in 0..self.samples {
            let plane = self.plane(data, index + sample * count, 1, rows);
            for (pixel, value) in output.chunks_exact_mut(self.samples).zip(plane) {
                pixel[sample] = value;
            }
        }
        output
    }

    fn plane(&self, data: &[u8], index: usize, samples: usize, rows: usize) -> Vec<u8> {
        let (start, length) = self.pieces.places[index];
        let across = self.pieces.width * samples;
        let stride = (across * self.bits).div_ceil(8);
        let limit = stride * rows;
        let mut packed = Cow::Borrowed(&data[start..start + length]);
        if self.low_first {
            packed.to_mut().iter_mut().for_each(|byte| *byte = byte.reverse_bits());
        }
        let mut bytes = match self.packing {
            // Some programs write the wrong length, so take what the size calls for.
            Packing::None if !self.low_first => data[start..(start + limit).min(data.len())].to_vec(),
            Packing::None | Packing::Jpeg => packed.into_owned(),
            Packing::Fax { scheme, mixed } => ccitt::decode(&packed, scheme, mixed, self.pieces.width, rows),
            Packing::Lzw => unpack::lzw(&packed, limit),
            Packing::Deflate => unpack::inflate(&packed, limit),
            Packing::PackBits => unpack::packbits(&packed, limit),
        };
        bytes.resize(limit, 0);
        if self.differences {
            for row in bytes.chunks_exact_mut(stride) {
                self.add_up(row, samples);
            }
        }
        match self.bits {
            8 => bytes,
            16 | 32 => {
                let size = self.bits / 8;
                bytes.iter().skip(if self.little { size - 1 } else { 0 }).step_by(size).copied().collect()
            }
            bits => {
                let most = (1u16 << bits) - 1;
                // Palette positions stay as they are.
                let scale = if self.colours == Colours::Palette { 1 } else { 255 / most };
                let mut output = Vec::with_capacity(across * rows);
                for row in bytes.chunks_exact(stride) {
                    let values = row.iter().flat_map(|&byte| (0..8 / bits).map(move |place| u16::from(byte) >> (8 - bits - place * bits) & most));
                    output.extend(values.take(across).map(|value| (value * scale) as u8));
                }
                output
            }
        }
    }

    /// Turns differences back into values.
    fn add_up(&self, row: &mut [u8], samples: usize) {
        let size = self.bits / 8;
        let back = samples * size;
        match size {
            1 => {
                for at in back..row.len() {
                    row[at] = row[at].wrapping_add(row[at - back]);
                }
            }
            2 | 4 => {
                for at in (back..row.len()).step_by(size) {
                    let mut carry = 0u16;
                    for place in 0..size {
                        let place = if self.little { place } else { size - 1 - place };
                        carry += u16::from(row[at + place]) + u16::from(row[at + place - back]);
                        row[at + place] = carry as u8;
                        carry >>= 8;
                    }
                }
            }
            _ => {}
        }
    }

    fn paint(&self, line: &[u8], target: &mut [u8]) {
        let first_extra = if self.colours == Colours::Cmyk { 4 } else if self.colours == Colours::Rgb { 3 } else { 1 };
        // Most files give palette colours in 16 bits, a few in 8.
        let shift = if self.palette.iter().any(|&value| value > 255) { 8 } else { 0 };
        let entries = 1usize << self.bits.min(8);
        for (pixel, output) in line.chunks_exact(self.samples).zip(target.as_chunks_mut::<4>().0) {
            if self.gives_inks() {
                output.copy_from_slice(&pixel[..4]);
                continue;
            }
            let colour = match self.colours {
                Colours::Inverted => [255 - pixel[0]; 3],
                Colours::Gray => [pixel[0]; 3],
                Colours::Palette => [0, 1, 2].map(|part| (self.palette[part * entries + usize::from(pixel[0])] >> shift) as u8),
                Colours::Rgb | Colours::YCbCr => [pixel[0], pixel[1], pixel[2]],
                Colours::Cmyk => [0, 1, 2].map(|part| (((255 - u32::from(pixel[part])) * (255 - u32::from(pixel[3])) + 127) / 255) as u8),
            };
            let opaque = if self.alpha == Alpha::None { 255 } else { pixel[first_extra] };
            output[..3].copy_from_slice(&colour);
            output[3] = opaque;
            if self.alpha == Alpha::Applied && opaque > 0 {
                for value in &mut output[..3] {
                    *value = ((u32::from(*value) * 255 + u32::from(opaque) / 2) / u32::from(opaque)).min(255) as u8;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tags with their type and values; a type of 4 is what most of them may use.
    type Tags<'a> = Vec<(u16, u16, Vec<u32>)>;

    /// Builds a file with one directory per page. Values that point at data are given as 0x8000_0000 plus a position in `data`.
    fn file(little: bool, data: &[u8], pages: &[Tags]) -> Vec<u8> {
        let two = |value: u32| if little { (value as u16).to_le_bytes() } else { (value as u16).to_be_bytes() };
        let four = |value: u32| if little { value.to_le_bytes() } else { value.to_be_bytes() };
        let mut output = if little { b"II".to_vec() } else { b"MM".to_vec() };
        output.extend(two(42));
        output.extend(four(8 + data.len() as u32));
        output.extend(data);
        for (index, tags) in pages.iter().enumerate() {
            let after = output.len() + 2 + tags.len() * 12 + 4;
            let mut apart = Vec::new();
            output.extend(two(tags.len() as u32));
            for (tag, kind, values) in tags {
                let bytes: Vec<u8> = values
                    .iter()
                    .flat_map(|&value| {
                        let value = if value & 0x8000_0000 != 0 { value - 0x8000_0000 + 8 } else { value };
                        match kind {
                            3 => two(value).to_vec(),
                            7 => vec![value as u8],
                            _ => four(value).to_vec(),
                        }
                    })
                    .collect();
                output.extend(two(u32::from(*tag)));
                output.extend(two(u32::from(*kind)));
                output.extend(four((if *kind == 5 { values.len() / 2 } else { values.len() }) as u32));
                if bytes.len() <= 4 {
                    output.extend(bytes.iter().copied().chain([0; 4]).take(4));
                } else {
                    output.extend(four((after + apart.len()) as u32));
                    apart.extend(bytes);
                }
            }
            let next = if index + 1 < pages.len() { after + apart.len() } else { 0 };
            output.extend(four(next as u32));
            output.extend(apart);
        }
        output
    }

    /// What every page needs: size, bits per sample, compression, colours, one strip at the start and samples per pixel.
    fn tags(width: u32, height: u32, bits: u32, packing: u32, colours: u32, samples: u32, length: u32) -> Tags<'static> {
        vec![
            (256, 4, vec![width]),
            (257, 4, vec![height]),
            (258, 3, vec![bits; samples as usize]),
            (259, 3, vec![packing]),
            (262, 3, vec![colours]),
            (273, 4, vec![0x8000_0000]),
            (277, 3, vec![samples]),
            (279, 4, vec![length]),
        ]
    }

    fn with(mut tags: Tags<'static>, more: &[(u16, u16, &[u32])]) -> Tags<'static> {
        for &(tag, kind, values) in more {
            tags.retain(|entry| entry.0 != tag);
            tags.push((tag, kind, values.to_vec()));
        }
        tags
    }

    fn only(data: &[u8]) -> Page {
        let mut pages = read_pages(data);
        assert_eq!(pages.len(), 1);
        pages.remove(0).unwrap()
    }

    fn gray(data: &[u8]) -> Vec<u8> {
        only(data).pixels(data).chunks(4).map(|pixel| pixel[0]).collect()
    }

    #[test]
    fn reads_both_byte_orders_and_depths() {
        for little in [true, false] {
            assert_eq!(gray(&file(little, &[1, 2, 3, 4, 5, 6], &[tags(3, 2, 8, 1, 1, 1, 6)])), [1, 2, 3, 4, 5, 6]);
            assert_eq!(gray(&file(little, &[0b0001_1011, 0b1100_0000], &[tags(3, 2, 2, 1, 1, 1, 2)])), [0, 85, 170, 255, 0, 0]);
            assert_eq!(gray(&file(little, &[0b0101_0000], &[tags(4, 1, 1, 1, 0, 1, 1)])), [255, 0, 255, 0]);
            let deep: Vec<u8> = [0x1234u16, 0xfedc].iter().flat_map(|value| if little { value.to_le_bytes() } else { value.to_be_bytes() }).collect();
            assert_eq!(gray(&file(little, &deep, &[tags(2, 1, 16, 1, 1, 1, 4)])), [0x12, 0xfe]);
        }
    }

    #[test]
    fn turns_differences_into_values() {
        // Deflate without compression around the samples.
        let packed = |samples: &[u8]| [&[0x78, 1, 1, samples.len() as u8, 0, !(samples.len() as u8), 0xff], samples].concat();
        let small = packed(&[10, 20, 30, 1, 2, 255]);
        let page = with(tags(2, 1, 8, 8, 2, 3, small.len() as u32), &[(317, 3, &[2])]);
        let data = file(true, &small, &[page]);
        assert_eq!(only(&data).pixels(&data), [10, 20, 30, 255, 11, 22, 29, 255]);
        // The low byte carries into the high one.
        for little in [true, false] {
            let values: Vec<u8> = [0x01ffu16, 0x0001].iter().flat_map(|value| if little { value.to_le_bytes() } else { value.to_be_bytes() }).collect();
            let deep = packed(&values);
            let page = with(tags(2, 1, 16, 8, 1, 1, deep.len() as u32), &[(317, 3, &[2])]);
            assert_eq!(gray(&file(little, &deep, &[page])), [1, 2]);
        }
    }

    #[test]
    fn converts_colours() {
        let rgba = |data: &[u8]| only(data).pixels(data);
        let palette = |scale: u32| [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110].map(|value| value * scale);
        for scale in [257, 1] {
            let data = file(true, &[0b0110_0000], &[with(tags(2, 1, 2, 1, 3, 1, 1), &[(320, 3, &palette(scale))])]);
            assert_eq!(rgba(&data), [10, 50, 90, 255, 20, 60, 100, 255]);
        }
        // Inks stay as they are, unless a pixel can be see-through.
        let inks = file(true, &[0, 255, 0, 0, 0, 0, 0, 128], &[tags(2, 1, 8, 1, 5, 4, 8)]);
        assert!(only(&inks).gives_inks());
        assert_eq!(rgba(&inks), [0, 255, 0, 0, 0, 0, 0, 128]);
        let clear_inks = file(true, &[0, 255, 0, 0, 200, 0, 0, 0, 128, 7], &[with(tags(2, 1, 8, 1, 5, 5, 10), &[(338, 3, &[2])])]);
        assert!(!only(&clear_inks).gives_inks());
        assert_eq!(rgba(&clear_inks), [255, 0, 255, 200, 127, 127, 127, 7]);
        let clear = |kind: u32| file(true, &[100, 50, 0, 128, 9, 9, 9, 0], &[with(tags(2, 1, 8, 1, 2, 4, 8), &[(338, 3, &[kind])])]);
        assert_eq!(rgba(&clear(2)), [100, 50, 0, 128, 9, 9, 9, 0]);
        assert_eq!(rgba(&clear(1)), [199, 100, 0, 128, 9, 9, 9, 0]);
        assert_eq!(rgba(&clear(0)), [100, 50, 0, 255, 9, 9, 9, 255]);
    }

    #[test]
    fn puts_strips_tiles_and_planes_in_place() {
        let strips = with(tags(2, 3, 8, 1, 1, 1, 0), &[(273, 4, &[0x8000_0002, 0x8000_0000]), (278, 3, &[2]), (279, 4, &[4, 2])]);
        assert_eq!(gray(&file(true, &[5, 6, 1, 2, 3, 4], &[strips])), [1, 2, 3, 4, 5, 6]);
        // Two tiles of 2 × 2 for a page of 3 × 1; the rest of them is padding.
        let tiles = with(tags(3, 1, 8, 1, 1, 1, 0), &[(322, 3, &[2]), (323, 3, &[2]), (324, 4, &[0x8000_0000, 0x8000_0004]), (325, 4, &[4, 4])]);
        assert_eq!(gray(&file(true, &[1, 2, 0, 0, 3, 9, 9, 9], &[tiles])), [1, 2, 3]);
        let places = [0x8000_0000, 0x8000_0002, 0x8000_0004];
        let planes = with(tags(2, 1, 8, 1, 2, 3, 0), &[(284, 3, &[2]), (273, 4, &places), (279, 4, &[2, 2, 2])]);
        let data = file(true, &[1, 4, 2, 5, 3, 6], &[planes]);
        assert_eq!(only(&data).pixels(&data), [1, 2, 3, 255, 4, 5, 6, 255]);
    }

    #[test]
    fn lists_pages_without_thumbnails() {
        let page = tags(1, 1, 8, 1, 1, 1, 1);
        let data = file(true, &[7], &[page.clone(), with(page.clone(), &[(254, 4, &[1])]), with(page.clone(), &[(254, 4, &[2]), (256, 4, &[2])])]);
        assert_eq!(read_pages(&data).iter().map(|page| page.as_ref().unwrap().width).collect::<Vec<_>>(), [1, 2]);
        // The next page is this one again.
        let mut again = file(true, &[7], &[page]);
        let end = again.len() - 4;
        again[end] = 9;
        assert_eq!(read_pages(&again).len(), 1);
        assert!(read_pages(b"II*\0").is_empty());
        assert!(read_pages(b"").is_empty());
    }

    #[test]
    fn tells_how_a_page_is_shown() {
        let fax = with(tags(1, 1, 8, 1, 1, 1, 1), &[(274, 3, &[6]), (282, 5, &[204, 1]), (283, 5, &[98, 1]), (34675, 7, &[1, 2, 3, 4, 5])]);
        let data = file(false, &[7], &[fax]);
        let page = only(&data);
        assert_eq!((page.orientation, (page.stretch * 98.0).round()), (6, 204.0));
        assert_eq!(read_size(&data), Some((1, 1)));
        let (at, length) = page.profile.unwrap();
        assert_eq!(data[at..at + length], [1, 2, 3, 4, 5]);
        let square = with(tags(1, 1, 8, 1, 1, 1, 1), &[(274, 3, &[9]), (282, 5, &[300, 1]), (283, 5, &[301, 1])]);
        let page = only(&file(false, &[7], &[square]));
        assert_eq!((page.orientation, page.stretch, page.profile), (1, 1.0, None));
    }

    #[test]
    fn completes_jpeg_pieces() {
        let data = [&[0xff, 0xd8, 0xff, 0xdb, 0xff, 0xd9][..], &[0xff, 0xd8, 0xff, 0xda, 1, 0xff, 0xd9]].concat();
        let page = with(tags(4, 2, 8, 7, 6, 3, 7), &[(273, 4, &[0x8000_0006, 0x8000_0006]), (278, 3, &[1]), (279, 4, &[7, 7])]);
        let mut data = file(true, &data, &[with(page, &[(347, 7, &[0; 6])])]);
        // Point the shared tables at the start of the data.
        let tables = data.windows(2).rposition(|pair| pair == [0x5b, 1]).unwrap() + 8;
        data[tables..tables + 4].copy_from_slice(&[8, 0, 0, 0]);
        let page = only(&data);
        assert_eq!(page.jpeg_count(), 2);
        assert_eq!(page.piece_size(), (4, 1));
        assert_eq!(page.jpeg(&data, 1).unwrap(), b"\xff\xd8\xff\xee\x00\x0eAdobe\0\x64\0\0\0\0\x01\xff\xdb\xff\xda\x01\xff\xd9");
        assert_eq!(page.jpeg(&data, 2), None);
    }

    #[test]
    fn says_what_is_wrong() {
        let page = |change: &[(u16, u16, &[u32])]| read_pages(&file(true, &[7], &[with(tags(1, 1, 8, 1, 1, 1, 1), change)])).remove(0).map(|_| ());
        assert_eq!(page(&[]), Ok(()));
        assert_eq!(page(&[(256, 4, &[0])]), Err(Problem::Damaged));
        assert_eq!(page(&[(273, 4, &[9999])]), Err(Problem::Damaged));
        assert_eq!(page(&[(278, 4, &[0])]), Err(Problem::Damaged));
        assert_eq!(page(&[(256, 4, &[20_000]), (257, 4, &[20_000])]), Err(Problem::TooLarge));
        assert_eq!(page(&[(256, 4, &[u32::MAX >> 1]), (257, 4, &[u32::MAX >> 1])]), Err(Problem::TooLarge));
        assert_eq!(page(&[(259, 3, &[6])]), Err(Problem::Packing));
        assert_eq!(page(&[(262, 3, &[8])]), Err(Problem::Colours));
        assert_eq!(page(&[(339, 3, &[3])]), Err(Problem::Colours));
        assert_eq!(page(&[(258, 3, &[12])]), Err(Problem::Colours));
    }
}
