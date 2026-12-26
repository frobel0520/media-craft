//! Privacy metadata & EXIF/TIFF IFD inspector for JPEG, PNG, and WebP.

use crate::format::ImageFormat;
use crate::heif::read_heif;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MetadataReport {
    pub has_exif: bool,
    pub has_gps: bool,
    pub has_xmp: bool,
    pub has_icc: bool,
    pub has_comments: bool,
    pub metadata_bytes: usize,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub software: Option<String>,
    pub date_time: Option<String>,
    /// Print resolution across, as the file states it. Many cameras write 72 without meaning anything by it.
    pub dpi: Option<u32>,
    pub tags_found: Vec<String>,
    /// Shown rotated by a quarter turn, so the stored width and height swap.
    pub sideways: bool,
    pub shot: ShotDetails,
}

/// How and where the photo was taken. Fractions stay as numerator and denominator.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShotDetails {
    pub exposure: Option<(u32, u32)>,
    pub aperture: Option<(u32, u32)>,
    pub iso: Option<u32>,
    pub focal_length: Option<(u32, u32)>,
    pub focal_length_35mm: Option<u32>,
    pub lens: Option<String>,
    /// Latitude and longitude in millionths of a degree; south and west are negative.
    pub location: Option<(i32, i32)>,
}

pub(crate) const EXIF_PREFIX: &[u8] = b"Exif\0\0";
pub(crate) const ICC_PREFIX: &[u8] = b"ICC_PROFILE\0";

/// Smallest valid TIFF block: one IFD holding only the orientation tag.
/// Phones store upright photos sideways plus this tag, so dropping it would turn the picture.
pub(crate) fn orientation_only_tiff(orientation: u16) -> [u8; 26] {
    let mut tiff = *b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\0\0\0\0\0\0\0\0";
    tiff[18..20].copy_from_slice(&orientation.to_le_bytes());
    tiff
}

/// Orientation from IFD0 when it changes how the picture is shown (2..=8).
pub(crate) fn read_orientation(tiff: &[u8]) -> Option<u16> {
    let le = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let ifd = read_u32(tiff, 4, le)? as usize;
    let count = read_u16(tiff, ifd, le)? as usize;
    (0..count.min(128)).find_map(|idx| {
        let entry = ifd.checked_add(2 + idx * 12)?;
        let is_orientation = read_u16(tiff, entry, le)? == 0x0112 && read_u16(tiff, entry + 2, le)? == 3;
        let value = read_u16(tiff, entry + 8, le)?;
        (is_orientation && (2..=8).contains(&value)).then_some(value)
    })
}

fn is_sideways(tiff: &[u8]) -> bool {
    read_orientation(tiff).is_some_and(|value| value >= 5)
}

/// Our own minimal block says nothing about the person or the camera.
fn is_orientation_only(tiff: &[u8]) -> bool {
    read_orientation(tiff).is_some_and(|value| tiff == orientation_only_tiff(value))
}

/// Fixed-size APP14 segment that tells decoders which colour transform was used.
pub(crate) fn is_adobe_color_marker(payload: &[u8]) -> bool {
    payload.len() == 12 && payload.starts_with(b"Adobe")
}

impl MetadataReport {
    pub fn has_privacy_risk(&self) -> bool {
        self.has_exif || self.has_gps || self.has_xmp || self.has_comments || !self.tags_found.is_empty()
    }

    fn push_tag(&mut self, tag: &str) {
        if !self.tags_found.iter().any(|existing| existing == tag) {
            self.tags_found.push(tag.to_string());
        }
    }
}

pub fn inspect_metadata(data: &[u8], format: ImageFormat) -> MetadataReport {
    match format {
        ImageFormat::Jpeg => inspect_jpeg(data),
        ImageFormat::Png => inspect_png(data),
        ImageFormat::Webp => inspect_webp(data),
        ImageFormat::Avif | ImageFormat::Heic => inspect_heif(data),
        ImageFormat::Tiff => inspect_tiff(data),
        _ => MetadataReport::default(),
    }
}

fn inspect_jpeg(data: &[u8]) -> MetadataReport {
    let mut report = MetadataReport::default();
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return report;
    }

    let mut i = 2usize;
    while i + 1 < data.len() {
        while i < data.len() && data[i] != 0xFF {
            i += 1;
        }
        while i < data.len() && data[i] == 0xFF {
            i += 1;
        }
        if i >= data.len() {
            break;
        }
        let marker = data[i];
        i += 1;

        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if i + 2 > data.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > data.len() {
            break;
        }
        let payload = &data[i + 2..i + seg_len];

        match marker {
            // JFIF counts its units from zero, TIFF from one.
            0xE0 if payload.starts_with(b"JFIF\0") && payload.len() >= 12 => {
                report.dpi = to_dpi(f64::from(u16::from_be_bytes([payload[8], payload[9]])), u16::from(payload[7]) + 1);
            }
            0xE1 => {
                // APP1: EXIF or XMP
                report.metadata_bytes = report.metadata_bytes.saturating_add(seg_len + 2);
                report.sideways |= payload.strip_prefix(EXIF_PREFIX).is_some_and(is_sideways);
                if payload.starts_with(EXIF_PREFIX) && is_orientation_only(&payload[6..]) {
                    report.metadata_bytes -= seg_len + 2;
                } else if payload.starts_with(EXIF_PREFIX) {
                    report.has_exif = true;
                    report.push_tag("EXIF");
                    parse_tiff_exif(&payload[6..], &mut report);
                } else if payload.starts_with(b"http://ns.adobe.com/xap/1.0/\0") {
                    report.has_xmp = true;
                    report.push_tag("XMP");
                } else {
                    report.push_tag("APP1");
                }
            }
            0xE2 => {
                if payload.starts_with(ICC_PREFIX) {
                    report.has_icc = true;
                }
            }
            0xED => {
                report.metadata_bytes = report.metadata_bytes.saturating_add(seg_len + 2);
                report.push_tag("IPTC");
            }
            0xEE if is_adobe_color_marker(payload) => {}
            0xE3..=0xEC | 0xEE..=0xEF => {
                report.metadata_bytes = report.metadata_bytes.saturating_add(seg_len + 2);
                report.push_tag("APP");
            }
            0xFE => {
                report.has_comments = true;
                report.metadata_bytes = report.metadata_bytes.saturating_add(seg_len + 2);
                report.push_tag("COMMENT");
            }
            _ => {}
        }

        i += seg_len;
    }

    report
}

fn inspect_png(data: &[u8]) -> MetadataReport {
    let mut report = MetadataReport::default();
    if data.len() < 8 || &data[..8] != b"\x89PNG\r\n\x1a\n" {
        return report;
    }

    let mut i = 8usize;
    while i + 12 <= data.len() {
        let len = u32::from_be_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]) as usize;
        let chunk_type = &data[i + 4..i + 8];
        let Some(next) = i.checked_add(12).and_then(|v| v.checked_add(len)) else {
            break;
        };
        if next > data.len() {
            break;
        }
        let payload = &data[i + 8..i + 8 + len];
        report.sideways |= chunk_type == b"eXIf" && is_sideways(payload);

        match chunk_type {
            b"eXIf" if is_orientation_only(payload) => {}
            b"eXIf" => {
                report.has_exif = true;
                report.metadata_bytes = report.metadata_bytes.saturating_add(len + 12);
                report.push_tag("eXIf");
                parse_tiff_exif(payload, &mut report);
            }
            b"tEXt" | b"zTXt" | b"iTXt" => {
                report.has_comments = true;
                report.metadata_bytes = report.metadata_bytes.saturating_add(len + 12);
                if chunk_type == b"iTXt" && payload.starts_with(b"XML:com.adobe.xmp\0") {
                    report.has_xmp = true;
                    report.push_tag("XMP");
                } else {
                    let label = core::str::from_utf8(chunk_type).unwrap_or("TEXT");
                    report.push_tag(label);
                }
            }
            b"tIME" => {
                report.metadata_bytes = report.metadata_bytes.saturating_add(len + 12);
                report.push_tag("tIME");
            }
            b"pHYs" if len == 9 && payload[8] == 1 => {
                report.dpi = to_dpi(f64::from(u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]])) / 100.0, 3);
            }
            b"iCCP" => report.has_icc = true,
            b"IEND" => break,
            _ => {}
        }

        i = next;
    }

    report
}

fn inspect_webp(data: &[u8]) -> MetadataReport {
    let mut report = MetadataReport::default();
    if data.len() < 12 || &data[..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return report;
    }

    let mut i = 12usize;
    while i + 8 <= data.len() {
        let fourcc = &data[i..i + 4];
        let size = u32::from_le_bytes([data[i + 4], data[i + 5], data[i + 6], data[i + 7]]) as usize;
        let padded = size.saturating_add(size & 1);
        let Some(data_end) = i.checked_add(8).and_then(|v| v.checked_add(size)) else {
            break;
        };
        if data_end > data.len() {
            break;
        }
        let payload = &data[i + 8..data_end];

        match fourcc {
            b"EXIF" if is_orientation_only(payload) => {}
            b"EXIF" => {
                report.has_exif = true;
                report.metadata_bytes = report.metadata_bytes.saturating_add(padded + 8);
                report.push_tag("EXIF");
                // Some encoders keep the JPEG prefix in front of the TIFF block.
                parse_tiff_exif(payload.strip_prefix(EXIF_PREFIX).unwrap_or(payload), &mut report);
            }
            b"XMP " => {
                report.has_xmp = true;
                report.metadata_bytes = report.metadata_bytes.saturating_add(padded + 8);
                report.push_tag("XMP");
            }
            b"ICCP" => report.has_icc = true,
            _ => {}
        }

        match i.checked_add(8).and_then(|v| v.checked_add(padded)) {
            Some(next) if next <= data.len() => i = next,
            _ => break,
        }
    }

    report
}

fn inspect_heif(data: &[u8]) -> MetadataReport {
    let mut report = MetadataReport::default();
    let Some(heif) = read_heif(data) else {
        return report;
    };
    // These files turn the picture with their own property and ignore the EXIF orientation.
    report.sideways = heif.quarter_turn;
    if heif.xmp {
        report.has_xmp = true;
        report.push_tag("XMP");
    }
    if let Some(tiff) = heif.exif.filter(|tiff| !is_orientation_only(tiff)) {
        report.has_exif = true;
        report.metadata_bytes = tiff.len();
        report.push_tag("EXIF");
        parse_tiff_exif(tiff, &mut report);
    }
    report
}

/// An EXIF block is a small TIFF file, so a TIFF file is read the same way.
fn inspect_tiff(data: &[u8]) -> MetadataReport {
    let mut report = MetadataReport { sideways: is_sideways(data), ..MetadataReport::default() };
    parse_tiff_exif(data, &mut report);
    report.has_exif = !report.tags_found.is_empty();
    report
}

/// Minimal TIFF/EXIF IFD parser (supports both Little-Endian `II` and Big-Endian `MM`).
fn parse_tiff_exif(tiff: &[u8], report: &mut MetadataReport) {
    if tiff.len() < 8 {
        return;
    }
    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let magic = read_u16(tiff, 2, little_endian);
    if magic != Some(42) {
        return;
    }
    let Some(ifd0_offset) = read_u32(tiff, 4, little_endian).map(|v| v as usize) else {
        return;
    };

    let mut exif_ifd_offset: Option<usize> = None;
    parse_ifd(tiff, ifd0_offset, little_endian, report, &mut exif_ifd_offset);

    if let Some(exif_off) = exif_ifd_offset {
        let mut ignored = None;
        parse_ifd(tiff, exif_off, little_endian, report, &mut ignored);
    }
}

fn parse_ifd(
    tiff: &[u8],
    offset: usize,
    le: bool,
    report: &mut MetadataReport,
    exif_ifd_out: &mut Option<usize>,
) {
    let Some(count) = read_u16(tiff, offset, le).map(|v| v as usize) else {
        return;
    };
    let (mut density, mut unit) = (None, 2);
    // Guard against malformed huge entry counts.
    let bounded = count.min(128);
    for idx in 0..bounded {
        let entry_off = match offset.checked_add(2).and_then(|v| v.checked_add(idx * 12)) {
            Some(v) if v + 12 <= tiff.len() => v,
            _ => break,
        };
        let Some(tag) = read_u16(tiff, entry_off, le) else {
            continue;
        };
        let Some(field_type) = read_u16(tiff, entry_off + 2, le) else {
            continue;
        };
        let Some(val_count) = read_u32(tiff, entry_off + 4, le).map(|v| v as usize) else {
            continue;
        };

        match tag {
            // Make
            0x010F if field_type == 2 => {
                if let Some(s) = read_ascii(tiff, entry_off + 8, val_count, le) {
                    report.camera_make = Some(s);
                    report.push_tag("Camera");
                }
            }
            // Model
            0x0110 if field_type == 2 => {
                if let Some(s) = read_ascii(tiff, entry_off + 8, val_count, le) {
                    report.camera_model = Some(s);
                    report.push_tag("Camera");
                }
            }
            0x011A if field_type == 5 => density = read_rational(tiff, entry_off + 8, 0, le),
            0x0128 if field_type == 3 => unit = read_u16(tiff, entry_off + 8, le).unwrap_or(2),
            // Software
            0x0131 if field_type == 2 => {
                if let Some(s) = read_ascii(tiff, entry_off + 8, val_count, le) {
                    report.software = Some(s);
                    report.push_tag("Software");
                }
            }
            // DateTime / DateTimeOriginal
            0x0132 | 0x9003 if field_type == 2 => {
                if (report.date_time.is_none() || tag == 0x9003)
                    && let Some(s) = read_ascii(tiff, entry_off + 8, val_count, le)
                {
                    report.date_time = Some(s);
                    report.push_tag("DateTime");
                }
            }
            // ExifIFDPointer
            0x8769 => {
                if let Some(ptr) = read_u32(tiff, entry_off + 8, le).map(|v| v as usize)
                    && ptr < tiff.len()
                    && ptr != offset
                {
                    *exif_ifd_out = Some(ptr);
                }
            }
            // GPSInfoIFDPointer
            0x8825 => {
                if let Some(ptr) = read_u32(tiff, entry_off + 8, le).map(|v| v as usize)
                    && ptr > 0
                    && ptr < tiff.len()
                {
                    report.has_gps = true;
                    report.push_tag("GPS");
                    report.shot.location = read_location(tiff, ptr, le);
                }
            }
            0x829A if field_type == 5 => report.shot.exposure = read_rational(tiff, entry_off + 8, 0, le),
            0x829D if field_type == 5 => report.shot.aperture = read_rational(tiff, entry_off + 8, 0, le),
            0x8827 if field_type == 3 => report.shot.iso = read_u16(tiff, entry_off + 8, le).filter(|&iso| iso > 0).map(u32::from),
            0x920A if field_type == 5 => report.shot.focal_length = read_rational(tiff, entry_off + 8, 0, le),
            0xA405 if field_type == 3 => {
                report.shot.focal_length_35mm = read_u16(tiff, entry_off + 8, le).filter(|&length| length > 0).map(u32::from);
            }
            0xA434 if field_type == 2 => report.shot.lens = read_ascii(tiff, entry_off + 8, val_count, le),
            _ => {}
        }
    }
    if report.dpi.is_none() {
        report.dpi = density.and_then(|(top, bottom)| to_dpi(f64::from(top) / f64::from(bottom), unit));
    }
}

/// The `index`-th fraction a field points at; a zero numerator or denominator means the camera did not know.
fn read_rational(tiff: &[u8], val_field_off: usize, index: usize, le: bool) -> Option<(u32, u32)> {
    let at = (read_u32(tiff, val_field_off, le)? as usize).checked_add(index * 8)?;
    let value = (read_u32(tiff, at, le)?, read_u32(tiff, at.checked_add(4)?, le)?);
    (value.0 > 0 && value.1 > 0).then_some(value)
}

/// Latitude and longitude from the GPS IFD, in millionths of a degree.
fn read_location(tiff: &[u8], ifd: usize, le: bool) -> Option<(i32, i32)> {
    let count = read_u16(tiff, ifd, le)? as usize;
    let field = |wanted: u16| {
        (0..count.min(64)).map(|idx| ifd + 2 + idx * 12).find(|&entry| read_u16(tiff, entry, le) == Some(wanted)).map(|entry| entry + 8)
    };
    let axis = |sign_tag: u16, negative: u8, limit: i64| {
        let value = field(sign_tag + 1)?;
        let mut micro = 0u64;
        // Degrees, minutes and seconds; phones may leave the last ones at zero.
        for (index, unit) in [3_600_000_000u64, 60_000_000, 1_000_000].into_iter().enumerate() {
            let at = (read_u32(tiff, value, le)? as usize).checked_add(index * 8)?;
            let (top, bottom) = (u64::from(read_u32(tiff, at, le)?), u64::from(read_u32(tiff, at.checked_add(4)?, le)?));
            if top > 0 {
                micro = micro.checked_add(top.checked_mul(unit)?.checked_div(bottom)?)?;
            }
        }
        let degrees = i64::try_from((micro + 1800) / 3600).ok().filter(|&degrees| degrees <= limit)?;
        let south_or_west = tiff.get(field(sign_tag)?)?.eq_ignore_ascii_case(&negative);
        i32::try_from(if south_or_west { -degrees } else { degrees }).ok()
    };
    // Cameras without a fix write zeros.
    Some((axis(1, b'S', 90_000_000)?, axis(3, b'W', 180_000_000)?)).filter(|&place| place != (0, 0))
}

pub(crate) fn read_u16(buf: &[u8], off: usize, le: bool) -> Option<u16> {
    let slice = buf.get(off..off.checked_add(2)?)?;
    Some(if le {
        u16::from_le_bytes([slice[0], slice[1]])
    } else {
        u16::from_be_bytes([slice[0], slice[1]])
    })
}

pub(crate) fn read_u32(buf: &[u8], off: usize, le: bool) -> Option<u32> {
    let slice = buf.get(off..off.checked_add(4)?)?;
    Some(if le {
        u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])
    } else {
        u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]])
    })
}

/// Dots per inch; `unit` is 2 for inches and 3 for centimetres.
fn to_dpi(density: f64, unit: u16) -> Option<u32> {
    let dpi = density * if unit == 3 { 2.54 } else { 1.0 };
    ((2..=3).contains(&unit) && (1.0..1_000_000.0).contains(&dpi)).then(|| dpi.round() as u32)
}

fn read_ascii(tiff: &[u8], val_field_off: usize, count: usize, le: bool) -> Option<String> {
    if count == 0 || count > 256 {
        return None;
    }
    let bytes = if count <= 4 {
        tiff.get(val_field_off..val_field_off + count)?
    } else {
        let ptr = read_u32(tiff, val_field_off, le)? as usize;
        tiff.get(ptr..ptr.checked_add(count)?)?
    };
    let trimmed = bytes
        .iter()
        .copied()
        .take_while(|&b| b != 0)
        .collect::<Vec<u8>>();
    let s = String::from_utf8_lossy(&trimmed).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

#[cfg(test)]
mod tests {
    use super::*;

    enum Value<'a> {
        Text(&'a [u8]),
        Short(u16),
        Fractions(&'a [(u32, u32)]),
    }

    /// One IFD placed at `start`; `links` are entries that point at another IFD.
    fn ifd(start: usize, le: bool, fields: &[(u16, Value)], links: &[(u16, usize)]) -> Vec<u8> {
        let two = |value: u16| if le { value.to_le_bytes() } else { value.to_be_bytes() };
        let four = |value: u32| if le { value.to_le_bytes() } else { value.to_be_bytes() };
        let total = fields.len() + links.len();
        let extra_start = start + 2 + total * 12 + 4;
        let (mut out, mut extra) = (two(total as u16).to_vec(), Vec::new());
        for (tag, value) in fields {
            let (kind, count, bytes) = match value {
                Value::Text(text) => (2, text.len(), text.to_vec()),
                Value::Short(number) => (3, 1, [two(*number), [0, 0]].concat()),
                Value::Fractions(list) => (5, list.len(), list.iter().flat_map(|&(top, bottom)| [four(top), four(bottom)].concat()).collect()),
            };
            out.extend(two(*tag));
            out.extend(two(kind));
            out.extend(four(count as u32));
            if bytes.len() <= 4 {
                out.extend(&bytes);
                out.extend(vec![0; 4 - bytes.len()]);
            } else {
                out.extend(four((extra_start + extra.len()) as u32));
                extra.extend(bytes);
            }
        }
        for &(tag, target) in links {
            out.extend(two(tag));
            out.extend(two(4));
            out.extend(four(1));
            out.extend(four(target as u32));
        }
        out.extend([0; 4]);
        out.extend(extra);
        out
    }

    fn photo(le: bool) -> Vec<u8> {
        let camera = [(0x0110, Value::Text(b"Test Phone\0"))];
        let shot = [
            (0x829A, Value::Fractions(&[(1, 250)])),
            (0x829D, Value::Fractions(&[(178, 100)])),
            (0x8827, Value::Short(64)),
            (0x9003, Value::Text(b"2026:12:25 14:03:22\0")),
            (0x920A, Value::Fractions(&[(686, 100)])),
            (0xA405, Value::Short(24)),
            (0xA434, Value::Text(b"Main Camera\0")),
        ];
        // 33°51'35.9"S 151°12'40"E
        let place = [
            (1, Value::Text(b"S\0")),
            (2, Value::Fractions(&[(33, 1), (51, 1), (3590, 100)])),
            (3, Value::Text(b"E\0")),
            (4, Value::Fractions(&[(151, 1), (12, 1), (40, 1)])),
        ];
        let first_len = ifd(8, le, &camera, &[(0x8769, 0), (0x8825, 0)]).len();
        let second = ifd(8 + first_len, le, &shot, &[]);
        let third_start = 8 + first_len + second.len();
        let mut tiff = if le { b"II*\0\x08\0\0\0".to_vec() } else { b"MM\0*\0\0\0\x08".to_vec() };
        tiff.extend(ifd(8, le, &camera, &[(0x8769, 8 + first_len), (0x8825, third_start)]));
        tiff.extend(second);
        tiff.extend(ifd(third_start, le, &place, &[]));
        tiff
    }

    fn read(tiff: &[u8]) -> MetadataReport {
        let mut report = MetadataReport::default();
        parse_tiff_exif(tiff, &mut report);
        report
    }

    #[test]
    fn reads_how_and_where_the_photo_was_taken() {
        for le in [true, false] {
            let report = read(&photo(le));
            assert_eq!(report.camera_model.as_deref(), Some("Test Phone"));
            assert_eq!(report.date_time.as_deref(), Some("2026:12:25 14:03:22"));
            assert_eq!(report.shot, ShotDetails {
                exposure: Some((1, 250)),
                aperture: Some((178, 100)),
                iso: Some(64),
                focal_length: Some((686, 100)),
                focal_length_35mm: Some(24),
                lens: Some("Main Camera".into()),
                location: Some((-33_859_972, 151_211_111)),
            });
        }
    }

    #[test]
    fn survives_every_truncation_and_flipped_byte() {
        let tiff = photo(true);
        for end in 0..tiff.len() {
            read(&tiff[..end]);
        }
        for at in 0..tiff.len() {
            for value in [0, 1, 0x7F, 0xFF] {
                let mut broken = tiff.clone();
                broken[at] = value;
                read(&broken);
            }
        }
    }
}
