//! The general-purpose compression methods found in TIFF files: PackBits, LZW and Deflate.
//! Damaged data gives as much as could be read.

/// Runs of equal bytes, as used on early Macs.
pub(super) fn packbits(data: &[u8], limit: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(limit);
    let mut at = 0;
    while output.len() < limit {
        let Some(&count) = data.get(at) else { break };
        at += 1;
        if count < 128 {
            let end = (at + usize::from(count) + 1).min(data.len());
            output.extend_from_slice(&data[at..end]);
            at = end;
        } else if count > 128 {
            let Some(&value) = data.get(at) else { break };
            at += 1;
            output.resize(output.len() + 257 - usize::from(count), value);
        }
    }
    output.truncate(limit);
    output
}

const CLEAR: usize = 256;
const END: usize = 257;
const LZW_ENTRIES: usize = 4096;

/// LZW with the most significant bit first. Codes grow one entry earlier than in GIF.
pub(super) fn lzw(data: &[u8], limit: usize) -> Vec<u8> {
    let mut output: Vec<u8> = Vec::with_capacity(limit);
    // Every entry is a piece of what has been written already.
    let mut pieces: Vec<(usize, usize)> = Vec::with_capacity(LZW_ENTRIES);
    let mut previous: Option<(usize, usize)> = None;
    let (mut held, mut bits, mut width) = (0u32, 0u32, 9u32);
    for &byte in data {
        held = held << 8 | u32::from(byte);
        bits += 8;
        if bits < width {
            continue;
        }
        bits -= width;
        let code = (held >> bits) as usize & ((1 << width) - 1);
        if code == END || output.len() >= limit {
            break;
        }
        if code == CLEAR {
            pieces.clear();
            previous = None;
            width = 9;
            continue;
        }
        let from = output.len();
        if code < 256 {
            output.push(code as u8);
        } else {
            // The entry being made right now repeats the previous piece and its first byte.
            let making = previous.map(|(start, length)| (start, length + 1));
            let Some((start, length)) = pieces.get(code - 258).copied().or(making.filter(|_| code - 258 == pieces.len())) else {
                break;
            };
            for index in start..start + length {
                output.push(output[index]);
            }
        }
        if let Some((start, length)) = previous
            && pieces.len() + 258 < LZW_ENTRIES
        {
            pieces.push((start, length + 1));
        }
        previous = Some((from, output.len() - from));
        width = match pieces.len() + 258 + 1 {
            0..512 => 9,
            512..1024 => 10,
            1024..2048 => 11,
            _ => 12,
        };
    }
    output.truncate(limit);
    output
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
    held: u32,
    count: u32,
}

impl Bits<'_> {
    fn need(&mut self, count: u32) -> Option<()> {
        while self.count < count {
            self.held |= u32::from(*self.data.get(self.at)?) << self.count;
            self.at += 1;
            self.count += 8;
        }
        Some(())
    }

    fn take(&mut self, count: u32) -> Option<usize> {
        self.need(count)?;
        let value = self.held & ((1 << count) - 1);
        self.held >>= count;
        self.count -= count;
        Some(value as usize)
    }
}

const MAX_CODE_BITS: usize = 15;

/// A Huffman code: how many codes there are of each length, and their symbols in order.
struct Codes {
    counts: [u16; MAX_CODE_BITS + 1],
    symbols: Vec<u16>,
}

impl Codes {
    fn new(lengths: &[u8]) -> Self {
        let mut counts = [0u16; MAX_CODE_BITS + 1];
        for &length in lengths {
            counts[usize::from(length)] += 1;
        }
        counts[0] = 0;
        let mut symbols = Vec::with_capacity(lengths.len());
        for wanted in 1..=MAX_CODE_BITS as u8 {
            symbols.extend((0u16..).zip(lengths).filter(|&(_, &length)| length == wanted).map(|(symbol, _)| symbol));
        }
        Self { counts, symbols }
    }

    fn read(&self, bits: &mut Bits) -> Option<usize> {
        let (mut code, mut first, mut index) = (0usize, 0usize, 0usize);
        for &count in &self.counts[1..] {
            code |= bits.take(1)?;
            let count = usize::from(count);
            if code < first + count {
                return self.symbols.get(index + code - first).map(|&symbol| usize::from(symbol));
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        None
    }
}

const LENGTH_BASE: [usize; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA: [u32; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
/// The order in which the lengths of the length codes are stored.
const ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/// Deflate inside a zlib wrapper (RFC 1950 and 1951).
pub(super) fn inflate(data: &[u8], limit: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(limit);
    let mut bits = Bits { data: data.get(2..).unwrap_or_default(), at: 0, held: 0, count: 0 };
    while output.len() < limit {
        let Some(last) = bits.take(1) else { break };
        if inflate_block(&mut bits, &mut output, limit).is_none() || last == 1 {
            break;
        }
    }
    output.truncate(limit);
    output
}

fn inflate_block(bits: &mut Bits, output: &mut Vec<u8>, limit: usize) -> Option<()> {
    let (lengths, distances) = match bits.take(2)? {
        0 => {
            bits.take(bits.count % 8)?;
            let length = bits.take(16)?;
            bits.take(16)?;
            for _ in 0..length {
                output.push(bits.take(8)? as u8);
            }
            return Some(());
        }
        1 => {
            let mut lengths = [8u8; 288];
            lengths[144..256].fill(9);
            lengths[256..280].fill(7);
            (Codes::new(&lengths), Codes::new(&[5; 30]))
        }
        2 => read_codes(bits)?,
        _ => return None,
    };
    while output.len() < limit {
        let symbol = lengths.read(bits)?;
        if symbol < 256 {
            output.push(symbol as u8);
            continue;
        }
        if symbol == 256 {
            break;
        }
        let length = LENGTH_BASE.get(symbol - 257)? + bits.take(LENGTH_EXTRA[symbol - 257])?;
        let symbol = distances.read(bits)?;
        // Distances double every two symbols.
        let distance = match symbol {
            0..2 => symbol + 1,
            2..30 => {
                let extra = symbol / 2 - 1;
                ((2 + symbol % 2) << extra) + 1 + bits.take(extra as u32)?
            }
            _ => return None,
        };
        let from = output.len().checked_sub(distance)?;
        for index in from..from + length {
            output.push(output[index]);
        }
    }
    Some(())
}

fn read_codes(bits: &mut Bits) -> Option<(Codes, Codes)> {
    let literals = bits.take(5)? + 257;
    let distances = bits.take(5)? + 1;
    let count = bits.take(4)? + 4;
    let mut lengths = [0u8; 19];
    for &place in &ORDER[..count] {
        lengths[place] = bits.take(3)? as u8;
    }
    let codes = Codes::new(&lengths);
    let mut lengths = Vec::with_capacity(literals + distances);
    while lengths.len() < literals + distances {
        let (value, times) = match codes.read(bits)? {
            16 => (*lengths.last()?, bits.take(2)? + 3),
            17 => (0, bits.take(3)? + 3),
            18 => (0, bits.take(7)? + 11),
            length => (length as u8, 1),
        };
        lengths.resize(lengths.len() + times, value);
    }
    Some((Codes::new(&lengths[..literals]), Codes::new(lengths.get(literals..literals + distances)?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpacks_the_example_from_the_packbits_description() {
        let packed = [0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0xfd, 0xaa, 0x03, 0x80, 0x00, 0x2a, 0x22, 0xf7, 0xaa];
        let plain = [
            0xaa, 0xaa, 0xaa, 0x80, 0x00, 0x2a, 0xaa, 0xaa, 0xaa, 0xaa, 0x80, 0x00, 0x2a, 0x22, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa,
        ];
        assert_eq!(packbits(&packed, 24), plain);
        assert_eq!(packbits(&packed, 5), plain[..5]);
        assert_eq!(packbits(&packed[..4], 24), plain[..4]);
    }

    /// Writes codes the way an encoder would, making them longer as the table grows.
    fn lzw_codes(codes: &[usize]) -> Vec<u8> {
        let (mut bits, mut entries) = (String::new(), 257);
        for &code in codes {
            let width = [511, 1023, 2047].iter().filter(|&&full| entries >= full).count() + 9;
            bits += &format!("{code:0width$b}");
            entries = if code == CLEAR { 257 } else { entries + 1 };
        }
        bits.as_bytes().chunks(8).map(|byte| byte.iter().enumerate().fold(0, |all, (place, &bit)| all | (bit & 1) << (7 - place))).collect()
    }

    #[test]
    fn unpacks_the_example_from_the_tiff_specification() {
        let packed = lzw_codes(&[CLEAR, 7, 258, 8, 8, 258, 6, 6, END]);
        assert_eq!(lzw(&packed, 100), [7, 7, 7, 8, 8, 7, 7, 6, 6]);
        assert_eq!(lzw(&packed, 4), [7, 7, 7, 8]);
        // A code nobody has made yet.
        assert_eq!(lzw(&lzw_codes(&[CLEAR, 7, 300]), 100), [7]);
    }

    #[test]
    fn follows_lzw_codes_as_they_grow() {
        // One value repeated: every code is the piece that is being made.
        let codes: Vec<usize> = [CLEAR, 9].into_iter().chain(258..4094).chain([CLEAR, 5, END]).collect();
        let plain = lzw(&lzw_codes(&codes), usize::MAX >> 40);
        let length = (1..=4094 - 258 + 1).sum::<usize>();
        assert_eq!(plain.len(), length + 1);
        assert!(plain[..length].iter().all(|&value| value == 9));
        assert_eq!(plain[length], 5);
    }

    fn bytes(hex: &str) -> Vec<u8> {
        hex.as_bytes().chunks(2).map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap()).collect()
    }

    #[test]
    fn unpacks_every_kind_of_deflate_block() {
        assert_eq!(inflate(&bytes("7801010500faff706c61696e06480215"), 100), b"plain");
        assert_eq!(inflate(&bytes("78dacb48cdc9c957c8402701680308b1"), 100), b"hello hello hello hello".to_vec());
        let packed = bytes("78da2bc94855282ccd4cce56482aca2fcf5348cbaf5028018ae52456552aa4e4a78339a97929609aba0a1393925352d3d2873c0500c24b7a0d");
        let plain = inflate(&packed, 1000);
        assert_eq!(plain.len(), 323);
        assert!(plain.starts_with(b"the quick brown fox the lazy dog the end the quick"));
        assert!(plain.ends_with(b"abcdefgabcd"));
        assert_eq!(inflate(&packed, 40), plain[..40]);
        assert!(plain.starts_with(&inflate(&packed[..30], 1000)));
    }
}
