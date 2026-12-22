//! Lossless binary metadata stripping for JPEG, PNG, and WebP.

use crate::crc32::crc32;
use crate::exif::{
    EXIF_PREFIX, ICC_PREFIX, is_adobe_color_marker, orientation_only_tiff, read_orientation,
};
use crate::format::{ImageFormat, detect_format};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StripResult {
    pub bytes: Vec<u8>,
    pub bytes_removed: usize,
    pub format: ImageFormat,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StripError {
    EmptyInput,
    UnsupportedFormat,
    MalformedFile(&'static str),
}

/// Losslessly strips EXIF, GPS, XMP, IPTC, comments, and ancillary text chunks from
/// JPEG, PNG, or WebP without re-encoding image pixel data.
///
/// What decides how the picture looks stays: colour profiles, the Adobe colour transform,
/// and the orientation, which is rewritten into an EXIF block that holds nothing else.
pub fn strip_metadata(data: &[u8]) -> Result<StripResult, StripError> {
    if data.is_empty() {
        return Err(StripError::EmptyInput);
    }
    let format = detect_format(data);
    let cleaned = match format {
        ImageFormat::Jpeg => strip_jpeg(data)?,
        ImageFormat::Png => strip_png(data)?,
        ImageFormat::Webp => strip_webp(data)?,
        _ => return Err(StripError::UnsupportedFormat),
    };
    let bytes_removed = data.len().saturating_sub(cleaned.len());
    Ok(StripResult {
        bytes: cleaned,
        bytes_removed,
        format,
    })
}

fn strip_jpeg(data: &[u8]) -> Result<Vec<u8>, StripError> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return Err(StripError::MalformedFile("Invalid JPEG SOI header"));
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&[0xFF, 0xD8]);

    let mut i = 2usize;
    let mut orientation_kept = false;
    while i < data.len() {
        if data[i] != 0xFF {
            return Err(StripError::MalformedFile("Expected JPEG marker prefix"));
        }
        while i < data.len() && data[i] == 0xFF {
            i += 1;
        }
        if i >= data.len() {
            break;
        }
        let marker = data[i];
        i += 1;

        // End of Image
        if marker == 0xD9 {
            out.extend_from_slice(&[0xFF, 0xD9]);
            break;
        }

        // Standalone markers (RST0..RST7, TEM)
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            out.extend_from_slice(&[0xFF, marker]);
            continue;
        }

        if i + 2 > data.len() {
            return Err(StripError::MalformedFile("Truncated JPEG segment length"));
        }
        let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > data.len() {
            return Err(StripError::MalformedFile("Invalid JPEG segment length"));
        }

        // Drop APP1..APP15 (EXIF, XMP, IPTC, vendor data) and COM (0xFE), except colour information.
        // Keep APP0 (JFIF) and all decoding/frame/Huffman/quantization tables.
        let payload = &data[i + 2..i + seg_len];
        let keep_segment = match marker {
            0xE2 => payload.starts_with(ICC_PREFIX),
            0xEE => is_adobe_color_marker(payload),
            0xE1..=0xEF | 0xFE => false,
            _ => true,
        };
        if keep_segment {
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(&data[i..i + seg_len]);
        } else if marker == 0xE1
            && !orientation_kept
            && let Some(orientation) = payload.strip_prefix(EXIF_PREFIX).and_then(read_orientation)
        {
            let tiff = orientation_only_tiff(orientation);
            out.extend_from_slice(&[0xFF, 0xE1, 0, (2 + EXIF_PREFIX.len() + tiff.len()) as u8]);
            out.extend_from_slice(EXIF_PREFIX);
            out.extend_from_slice(&tiff);
            orientation_kept = true;
        }

        i += seg_len;

        // Start of Scan: copy the entropy-coded data up to the next real marker. Phones append whole
        // extra files after the End of Image (motion photo videos, second pictures), so the rest of
        // the input must not be copied blindly.
        if marker == 0xDA {
            let end = scan_end(data, i);
            out.extend_from_slice(&data[i..end]);
            i = end;
        }
    }

    Ok(out)
}

/// Index of the marker that ends the entropy-coded data starting at `from`.
fn scan_end(data: &[u8], from: usize) -> usize {
    let mut i = from;
    while i + 1 < data.len() {
        // 0xFF00 is an escaped data byte and RST0..RST7 sit inside the scan.
        if data[i] == 0xFF && !matches!(data[i + 1], 0x00 | 0xD0..=0xD7 | 0xFF) {
            return i;
        }
        i += 1;
    }
    data.len()
}

fn strip_png(data: &[u8]) -> Result<Vec<u8>, StripError> {
    if data.len() < 8 || &data[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(StripError::MalformedFile("Invalid PNG signature"));
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..8]);

    let mut i = 8usize;
    let mut saw_iend = false;
    while i + 12 <= data.len() {
        let len = u32::from_be_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]) as usize;
        let chunk_type = &data[i + 4..i + 8];
        let Some(next) = i.checked_add(12).and_then(|v| v.checked_add(len)) else {
            return Err(StripError::MalformedFile("PNG chunk length overflow"));
        };
        if next > data.len() {
            return Err(StripError::MalformedFile("Truncated PNG chunk"));
        }

        // Keep critical chunks (uppercase first byte: IHDR, PLTE, IDAT, IEND) and
        // visual/animation ancillary chunks (tRNS, sRGB, gAMA, cHRM, iCCP, cICP, acTL, fcTL, fdAT).
        // Strip privacy/metadata ancillary chunks (eXIf, tEXt, zTXt, iTXt, tIME, pHYs, etc.).
        let is_critical = (chunk_type[0] & 0x20) == 0;
        let keep_ancillary = matches!(
            chunk_type,
            b"tRNS" | b"sRGB" | b"gAMA" | b"cHRM" | b"iCCP" | b"cICP" | b"acTL" | b"fcTL" | b"fdAT"
        );

        if is_critical || keep_ancillary {
            out.extend_from_slice(&data[i..next]);
        } else if chunk_type == b"eXIf"
            && let Some(orientation) = read_orientation(&data[i + 8..next - 4])
        {
            let tiff = orientation_only_tiff(orientation);
            out.extend_from_slice(&(tiff.len() as u32).to_be_bytes());
            let crc_from = out.len();
            out.extend_from_slice(b"eXIf");
            out.extend_from_slice(&tiff);
            let crc = crc32(&out[crc_from..]);
            out.extend_from_slice(&crc.to_be_bytes());
        }

        i = next;
        if chunk_type == b"IEND" {
            saw_iend = true;
            break;
        }
    }

    if !saw_iend {
        return Err(StripError::MalformedFile("Missing PNG IEND chunk"));
    }

    Ok(out)
}

fn strip_webp(data: &[u8]) -> Result<Vec<u8>, StripError> {
    if data.len() < 12 || &data[..4] != b"RIFF" || &data[8..12] != b"WEBP" {
        return Err(StripError::MalformedFile("Invalid WebP RIFF header"));
    }

    let mut body = Vec::with_capacity(data.len());
    let mut i = 12usize;
    let mut vp8x_flags_pos: Option<usize> = None;
    let mut orientation_kept = false;

    while i + 8 <= data.len() {
        let fourcc = &data[i..i + 4];
        let size = u32::from_le_bytes([data[i + 4], data[i + 5], data[i + 6], data[i + 7]]) as usize;
        let padded = size.saturating_add(size & 1);
        let Some(next) = i.checked_add(8).and_then(|v| v.checked_add(padded)) else {
            return Err(StripError::MalformedFile("WebP chunk length overflow"));
        };
        let Some(data_end) = i.checked_add(8).and_then(|v| v.checked_add(size)) else {
            return Err(StripError::MalformedFile("WebP chunk data overflow"));
        };
        if data_end > data.len() {
            return Err(StripError::MalformedFile("Truncated WebP chunk"));
        }

        let payload = &data[i + 8..data_end];
        if fourcc == b"EXIF" {
            if let Some(orientation) = read_orientation(payload.strip_prefix(EXIF_PREFIX).unwrap_or(payload)) {
                let tiff = orientation_only_tiff(orientation);
                body.extend_from_slice(b"EXIF");
                body.extend_from_slice(&(tiff.len() as u32).to_le_bytes());
                body.extend_from_slice(&tiff);
                orientation_kept = true;
            }
        } else if fourcc != b"XMP " {
            if fourcc == b"VP8X" && size >= 1 {
                vp8x_flags_pos = Some(body.len() + 8);
            }
            let copy_end = next.min(data.len());
            body.extend_from_slice(&data[i..copy_end]);
            if copy_end < next {
                // Ensure even-byte RIFF padding if final chunk was odd-sized without trailing pad.
                body.push(0);
            }
        }

        i = next;
    }

    // Clear the EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags in VP8X for the chunks that are gone.
    if let Some(pos) = vp8x_flags_pos
        && let Some(flags) = body.get_mut(pos)
    {
        *flags &= !(0x04 | if orientation_kept { 0 } else { 0x08 });
    }

    let riff_size = (4usize.saturating_add(body.len())) as u32;
    let mut out = Vec::with_capacity(12 + body.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&body);
    Ok(out)
}
