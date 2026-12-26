//! Dates and resolutions that photo editors also write into XMP and Photoshop's own blocks.

use super::block::Moment;

/// XMP writes `2026-12-25T14:03:22`, possibly shorter and possibly followed by a fraction and a time zone.
/// Only the digits are replaced, so the length never changes.
pub fn set_xmp_moment(xmp: &mut [u8], moment: &Moment) {
    let mut wanted = *moment;
    [wanted[4], wanted[7], wanted[10]] = *b"--T";
    for name in ["exif:DateTimeOriginal", "exif:DateTimeDigitized", "photoshop:DateCreated", "xmp:CreateDate", "xmp:ModifyDate"] {
        for (from, to) in values(xmp, name.as_bytes()) {
            for (old, new) in xmp[from..to].iter_mut().zip(wanted) {
                if old.is_ascii_digit() != new.is_ascii_digit() {
                    break;
                }
                if new.is_ascii_digit() {
                    *old = new;
                }
            }
        }
    }
}

pub fn set_xmp_dpi(xmp: &mut Vec<u8>, dpi: u32) {
    for (name, value) in [("tiff:XResolution", format!("{dpi}/1")), ("tiff:YResolution", format!("{dpi}/1")), ("tiff:ResolutionUnit", "2".into())] {
        for (from, to) in values(xmp, name.as_bytes()).into_iter().rev() {
            xmp.splice(from..to, value.bytes());
        }
    }
}

/// Where the values of a property are, written as `name="value"` or as `<name>value</name>`.
fn values(xmp: &[u8], name: &[u8]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(next) = xmp[at..].windows(name.len()).position(|part| part == name) {
        at += next + name.len();
        let skipped = xmp[at..].iter().take_while(|byte| byte.is_ascii_whitespace() || **byte == b'=').count();
        let end = match xmp.get(at + skipped) {
            Some(&quote @ (b'"' | b'\'')) if skipped > 0 => quote,
            Some(b'>') if skipped == 0 && xmp[..at - name.len()].last() == Some(&b'<') => b'<',
            _ => continue,
        };
        let from = at + skipped + 1;
        if let Some(length) = xmp[from..].iter().position(|&byte| byte == end) {
            found.push((from, from + length));
        }
    }
    found
}

/// Positions of the data of one kind of block inside a JPEG segment written by Photoshop.
fn resources(segment: &[u8], wanted: u16) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut at = PHOTOSHOP.len();
    while segment.get(at..at + 4) == Some(b"8BIM") {
        let Some(name_length) = segment.get(at + 6) else { break };
        // The name with its length byte, and the data, both take an even number of bytes.
        let size_at = at + 6 + (usize::from(*name_length) + 2) / 2 * 2;
        let Some(size) = segment.get(size_at..size_at + 4).map(|size| size.iter().fold(0usize, |sum, &byte| sum << 8 | usize::from(byte))) else { break };
        let from = size_at + 4;
        if from + size > segment.len() {
            break;
        }
        if segment[at + 4..at + 6] == wanted.to_be_bytes() {
            found.push((from, from + size));
        }
        at = from + size.div_ceil(2) * 2;
    }
    found
}

pub const PHOTOSHOP: &[u8] = b"Photoshop 3.0\0";

pub fn set_photoshop_dpi(segment: &mut [u8], dpi: u32) {
    for (from, to) in resources(segment, 0x03ED) {
        if to - from == 16 {
            // Whole and fraction, shown per inch; then the same for the other direction.
            let side = [&(dpi << 16).to_be_bytes()[..], &[0, 1, 0, 1]].concat();
            segment[from..to].copy_from_slice(&side.repeat(2));
        }
    }
}

/// The caption record that news photos carry: one date and one time field for taking and one for scanning.
pub fn set_photoshop_moment(segment: &mut [u8], moment: &Moment) {
    let digits: Vec<u8> = moment.iter().copied().filter(u8::is_ascii_digit).collect();
    let (date, time) = digits.split_at(8);
    for (from, to) in resources(segment, 0x0404) {
        let mut at = from;
        while at + 5 <= to && segment[at] == 0x1C {
            let size = usize::from(segment[at + 3]) << 8 | usize::from(segment[at + 4]);
            let start = at + 5;
            // Longer fields use another way to write the size; none of them is a date.
            if start + size > to {
                break;
            }
            let wanted = match (segment[at + 1], segment[at + 2]) {
                (2, 55 | 62) => date,
                (2, 60 | 63) => time,
                _ => &[],
            };
            if size >= wanted.len() {
                segment[start..start + wanted.len()].copy_from_slice(wanted);
            }
            at = start + size;
        }
    }
}
