#![forbid(unsafe_code)]

pub mod ac3;
mod ac3_bits;
pub mod crc32;
pub mod encode;
pub mod exif;
pub mod format;
pub mod gif;
pub mod gif_build;
mod gif_codec;
pub mod gif_compress;
pub mod gif_edit;
mod heif;
mod imdct;
pub mod json;
mod lanes;
pub mod mp3;
pub mod photo_edit;
pub mod strip;
pub mod svg;
mod svg_numbers;
pub mod tiff;
pub mod video_clean;
pub mod webp;
pub mod zip;

use exif::{MetadataReport, inspect_metadata};
use format::{ImageFormat, detect_format, parse_dimensions};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectReport {
    pub format: ImageFormat,
    pub byte_length: usize,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub metadata: MetadataReport,
}

pub fn inspect_image(data: &[u8]) -> InspectReport {
    let format = detect_format(data);
    let metadata = inspect_metadata(data, format);
    // Report the size people see. Browsers ignore the tag in WebP files, so those keep the stored size.
    let dims = parse_dimensions(data, format).map(|(w, h)| if metadata.sideways { (h, w) } else { (w, h) });
    InspectReport {
        format,
        byte_length: data.len(),
        width: dims.map(|(w, _)| w),
        height: dims.map(|(_, h)| h),
        metadata,
    }
}

pub fn inspect_image_json(data: &[u8]) -> String {
    let report = inspect_image(data);
    json::serialize_inspect_report(&report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crc32::crc32;
    use crate::strip::strip_metadata;
    use crate::zip::{ZipEntry, build_zip};

    fn make_png_chunk(chunk_type: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(payload);
        let mut crc_input = Vec::with_capacity(4 + payload.len());
        crc_input.extend_from_slice(chunk_type);
        crc_input.extend_from_slice(payload);
        out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
        out
    }

    fn build_synthetic_png_with_text() -> Vec<u8> {
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        // IHDR: 640x480
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&640u32.to_be_bytes());
        ihdr.extend_from_slice(&480u32.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        png.extend_from_slice(&make_png_chunk(b"IHDR", &ihdr));
        png.extend_from_slice(&make_png_chunk(b"tEXt", b"Software\0SyntheticEditor"));
        png.extend_from_slice(&make_png_chunk(b"IDAT", b"\x78\x9c\x63\x00\x00\x00\x02\x00\x01"));
        png.extend_from_slice(&make_png_chunk(b"IEND", b""));
        png
    }

    fn build_synthetic_jpeg_with_exif_and_gps() -> Vec<u8> {
        // Minimal little-endian TIFF with IFD0 (Make="Acme", GPSInfoIFDPointer=0x36)
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II"); // Little endian
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset = 8
        // IFD0: 2 entries
        tiff.extend_from_slice(&2u16.to_le_bytes());
        // Entry 1: Make (0x010F), ASCII (2), count 5, offset 38 (8 + 2 + 24 + 4 = 38)
        tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&5u32.to_le_bytes());
        tiff.extend_from_slice(&38u32.to_le_bytes());
        // Entry 2: GPSInfoIFDPointer (0x8825), LONG (4), count 1, value 44
        tiff.extend_from_slice(&0x8825u16.to_le_bytes());
        tiff.extend_from_slice(&4u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&44u32.to_le_bytes());
        // Next IFD offset = 0
        tiff.extend_from_slice(&0u32.to_le_bytes());
        // Offset 38: "Acme\0" (5 bytes) + 1 pad
        tiff.extend_from_slice(b"Acme\0\0");
        // Offset 44: dummy GPS IFD
        tiff.extend_from_slice(&0u16.to_le_bytes());

        let mut app1 = Vec::new();
        app1.extend_from_slice(b"Exif\0\0");
        app1.extend_from_slice(&tiff);

        let mut jpeg = Vec::new();
        jpeg.extend_from_slice(&[0xFF, 0xD8]); // SOI
        // APP1 segment
        jpeg.extend_from_slice(&[0xFF, 0xE1]);
        jpeg.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(&app1);
        // COM segment
        let comment = b"secret-note";
        jpeg.extend_from_slice(&[0xFF, 0xFE]);
        jpeg.extend_from_slice(&((comment.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(comment);
        // SOF0: 1200x800
        let sof0 = [8u8, 0x03, 0x20, 0x04, 0xB0, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0];
        jpeg.extend_from_slice(&[0xFF, 0xC0]);
        jpeg.extend_from_slice(&((sof0.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(&sof0);
        // SOS + dummy entropy data + EOI
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0xAA, 0xBB, 0xFF, 0xD9]);
        jpeg
    }

    fn build_synthetic_webp_with_exif() -> Vec<u8> {
        let mut body = Vec::new();
        // VP8X (10 bytes): flags = 0x08 (EXIF), width = 320 (319), height = 240 (239)
        body.extend_from_slice(b"VP8X");
        body.extend_from_slice(&10u32.to_le_bytes());
        body.extend_from_slice(&[0x08, 0, 0, 0]);
        body.extend_from_slice(&[0x3F, 0x01, 0x00]); // 319 + 1 = 320
        body.extend_from_slice(&[0xEF, 0x00, 0x00]); // 239 + 1 = 240
        // Dummy VP8L chunk
        body.extend_from_slice(b"VP8L");
        body.extend_from_slice(&4u32.to_le_bytes());
        body.extend_from_slice(&[0x2F, 0, 0, 0]);
        // EXIF chunk
        body.extend_from_slice(b"EXIF");
        body.extend_from_slice(&6u32.to_le_bytes());
        body.extend_from_slice(b"Exif\0\0");

        let mut webp = Vec::new();
        webp.extend_from_slice(b"RIFF");
        webp.extend_from_slice(&((4 + body.len()) as u32).to_le_bytes());
        webp.extend_from_slice(b"WEBP");
        webp.extend_from_slice(&body);
        webp
    }

    #[test]
    fn inspects_and_strips_jpeg_exif_gps_and_comment() {
        let jpeg = build_synthetic_jpeg_with_exif_and_gps();
        let before = inspect_image(&jpeg);
        assert_eq!(before.format, ImageFormat::Jpeg);
        assert_eq!(before.width, Some(1200));
        assert_eq!(before.height, Some(800));
        assert!(before.metadata.has_exif);
        assert!(before.metadata.has_gps);
        assert!(before.metadata.has_comments);
        assert_eq!(before.metadata.camera_make.as_deref(), Some("Acme"));

        let stripped = strip_metadata(&jpeg).expect("strip jpeg");
        assert!(stripped.bytes_removed > 50);

        let after = inspect_image(&stripped.bytes);
        assert_eq!(after.format, ImageFormat::Jpeg);
        assert_eq!(after.width, Some(1200));
        assert_eq!(after.height, Some(800));
        assert!(!after.metadata.has_exif);
        assert!(!after.metadata.has_gps);
        assert!(!after.metadata.has_comments);
        assert!(!after.metadata.has_privacy_risk());
    }

    /// Big-endian TIFF, as phones write it: orientation, a camera model, and a GPS pointer.
    fn phone_tiff(orientation: u16) -> Vec<u8> {
        let mut tiff = b"MM\0\x2A\0\0\0\x08\0\x03".to_vec();
        tiff.extend_from_slice(b"\x01\x10\0\x02\0\0\0\x04X10\0");
        tiff.extend_from_slice(b"\x01\x12\0\x03\0\0\0\x01");
        tiff.extend_from_slice(&orientation.to_be_bytes());
        tiff.extend_from_slice(b"\0\0\x88\x25\0\x04\0\0\0\x01\0\0\0\x32\0\0\0\0\0\0");
        tiff
    }

    fn jpeg_segment(marker: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![0xFF, marker];
        out.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    fn riff_chunk(name: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        [name.as_slice(), &(payload.len() as u32).to_le_bytes(), payload].concat()
    }

    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|window| window == needle)
    }

    #[test]
    fn stripping_a_jpeg_keeps_orientation_and_colour_but_nothing_personal() {
        let icc = b"ICC_PROFILE\0\x01\x01display-p3";
        let adobe = b"Adobe\0\x64\0\0\0\0\x01";
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend(jpeg_segment(0xE1, &[b"Exif\0\0".as_slice(), &phone_tiff(6)].concat()));
        jpeg.extend(jpeg_segment(0xE2, icc));
        jpeg.extend(jpeg_segment(0xE2, b"MPF\0second-picture-index"));
        jpeg.extend(jpeg_segment(0xEE, adobe));
        jpeg.extend(jpeg_segment(0xEE, b"vendor-note"));
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 0x3F, 0, 0xAA, 0xFF, 0xD9]);

        let before = inspect_image(&jpeg).metadata;
        assert!(before.has_gps && before.has_icc);
        assert_eq!(before.tags_found, ["EXIF", "Camera", "GPS", "APP"]);

        let stripped = strip_metadata(&jpeg).expect("strip jpeg").bytes;
        assert!(contains(&stripped, &jpeg_segment(0xE2, icc)));
        assert!(contains(&stripped, &jpeg_segment(0xEE, adobe)));
        assert!(!contains(&stripped, b"X10") && !contains(&stripped, b"vendor-note") && !contains(&stripped, b"MPF"));
        let exif = [b"Exif\0\0".as_slice(), &crate::exif::orientation_only_tiff(6)].concat();
        assert!(contains(&stripped, &jpeg_segment(0xE1, &exif)));

        let after = inspect_image(&stripped).metadata;
        assert!(after.has_icc && !after.has_privacy_risk());
        assert_eq!(after.metadata_bytes, 0);
        assert_eq!(strip_metadata(&stripped).expect("strip again").bytes, stripped);
    }

    #[test]
    fn stripping_an_upright_jpeg_adds_no_exif() {
        for orientation in [0, 1, 9] {
            let mut jpeg = vec![0xFF, 0xD8];
            jpeg.extend(jpeg_segment(0xE1, &[b"Exif\0\0".as_slice(), &phone_tiff(orientation)].concat()));
            jpeg.extend_from_slice(&[0xFF, 0xD9]);
            assert_eq!(strip_metadata(&jpeg).expect("strip jpeg").bytes, [0xFF, 0xD8, 0xFF, 0xD9]);
        }
    }

    #[test]
    fn reports_the_size_people_see() {
        let frame = [8, 0, 20, 0, 40, 1, 1, 0x11, 0];
        for (orientation, expected) in [(1, (40, 20)), (3, (40, 20)), (5, (20, 40)), (6, (20, 40)), (8, (20, 40))] {
            let mut jpeg = vec![0xFF, 0xD8];
            jpeg.extend(jpeg_segment(0xE1, &[b"Exif\0\0".as_slice(), &phone_tiff(orientation)].concat()));
            jpeg.extend(jpeg_segment(0xC0, &frame));
            jpeg.extend_from_slice(&[0xFF, 0xD9]);
            let stripped = strip_metadata(&jpeg).expect("strip jpeg").bytes;

            let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
            png.extend(make_png_chunk(b"IHDR", &[0, 0, 0, 40, 0, 0, 0, 20, 8, 2, 0, 0, 0]));
            png.extend(make_png_chunk(b"eXIf", &phone_tiff(orientation)));
            for image in [&jpeg, &stripped, &png] {
                let report = inspect_image(image);
                assert_eq!((report.width, report.height), (Some(expected.0), Some(expected.1)), "orientation {orientation}");
            }
        }

        let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
        webp.extend(riff_chunk(b"VP8X", &[8, 0, 0, 0, 39, 0, 0, 19, 0, 0]));
        webp.extend(riff_chunk(b"EXIF", &phone_tiff(6)));
        let size = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&size.to_le_bytes());
        let report = inspect_image(&webp);
        assert_eq!((report.width, report.height), (Some(40), Some(20)));
    }

    #[test]
    fn stripping_a_jpeg_drops_files_appended_after_the_picture() {
        // Progressive layout: two scans with a table in between, a restart marker, and an escaped 0xFF.
        let mut picture = vec![0xFF, 0xD8];
        picture.extend(jpeg_segment(0xDA, &[1, 1, 0, 0, 0, 0]));
        picture.extend_from_slice(&[0xAA, 0xFF, 0x00, 0xBB, 0xFF, 0xD0, 0xCC]);
        picture.extend(jpeg_segment(0xC4, &[0x10, 0x01]));
        picture.extend(jpeg_segment(0xDA, &[1, 1, 0, 1, 0x3F, 0]));
        picture.extend_from_slice(&[0xDD, 0xFF, 0xD9]);

        let motion_photo = [picture.as_slice(), b"\0\0\0\x18ftypmp42 video with sound and place"].concat();
        assert_eq!(strip_metadata(&motion_photo).expect("strip jpeg").bytes, picture);

        let truncated = &picture[..picture.len() - 2];
        assert_eq!(strip_metadata(truncated).expect("strip truncated jpeg").bytes, truncated);
    }

    #[test]
    fn stripping_png_and_webp_keeps_orientation_and_colour() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        let profile = make_png_chunk(b"iCCP", b"P3\0\0data");
        png.extend_from_slice(&make_png_chunk(b"IHDR", &[0, 0, 0, 4, 0, 0, 0, 3, 8, 2, 0, 0, 0]));
        png.extend_from_slice(&profile);
        png.extend_from_slice(&make_png_chunk(b"eXIf", &phone_tiff(8)));
        png.extend_from_slice(&make_png_chunk(b"IEND", b""));
        let stripped = strip_metadata(&png).expect("strip png").bytes;
        assert!(contains(&stripped, &profile));
        assert!(contains(&stripped, &make_png_chunk(b"eXIf", &crate::exif::orientation_only_tiff(8))));
        assert!(!inspect_image(&stripped).metadata.has_privacy_risk());

        let body = [
            riff_chunk(b"VP8X", &[0x2C, 0, 0, 0, 3, 0, 0, 2, 0, 0]),
            riff_chunk(b"ICCP", b"p3p3"),
            riff_chunk(b"VP8L", &[0x2F, 0, 0, 0]),
            riff_chunk(b"EXIF", &phone_tiff(6)),
            riff_chunk(b"XMP ", b"note"),
        ]
        .concat();
        let webp = [b"RIFF".as_slice(), &((4 + body.len()) as u32).to_le_bytes(), b"WEBP", &body].concat();
        let stripped = strip_metadata(&webp).expect("strip webp").bytes;
        // ICC and EXIF stay announced, XMP does not.
        assert_eq!(stripped[20], 0x28);
        assert!(contains(&stripped, b"p3p3") && !contains(&stripped, b"note") && !contains(&stripped, b"X10"));
        assert!(contains(&stripped, &riff_chunk(b"EXIF", &crate::exif::orientation_only_tiff(6))));
        assert_eq!(u32::from_le_bytes(stripped[4..8].try_into().unwrap()) as usize, stripped.len() - 8);
        assert!(!inspect_image(&stripped).metadata.has_privacy_risk());
    }

    #[test]
    fn inspects_and_strips_png_text_chunks() {
        let png = build_synthetic_png_with_text();
        let before = inspect_image(&png);
        assert_eq!(before.format, ImageFormat::Png);
        assert_eq!(before.width, Some(640));
        assert_eq!(before.height, Some(480));
        assert!(before.metadata.has_comments);

        let stripped = strip_metadata(&png).expect("strip png");
        assert!(stripped.bytes_removed > 20);

        let after = inspect_image(&stripped.bytes);
        assert_eq!(after.format, ImageFormat::Png);
        assert_eq!(after.width, Some(640));
        assert_eq!(after.height, Some(480));
        assert!(!after.metadata.has_privacy_risk());
    }

    #[test]
    fn inspects_and_strips_webp_exif_and_clears_vp8x_flag() {
        let webp = build_synthetic_webp_with_exif();
        let before = inspect_image(&webp);
        assert_eq!(before.format, ImageFormat::Webp);
        assert_eq!(before.width, Some(320));
        assert_eq!(before.height, Some(240));
        assert!(before.metadata.has_exif);

        let stripped = strip_metadata(&webp).expect("strip webp");
        assert_eq!(stripped.bytes_removed, 14);
        // VP8X flag byte at index 20 should have EXIF bit (0x08) cleared
        assert_eq!(stripped.bytes[20] & 0x08, 0);

        let after = inspect_image(&stripped.bytes);
        assert_eq!(after.width, Some(320));
        assert_eq!(after.height, Some(240));
        assert!(!after.metadata.has_exif);
    }

    #[test]
    fn builds_valid_zip_archive_with_sanitized_paths() {
        let zip = build_zip(&[
            ZipEntry { name: "../unsafe/a.webp", data: b"hello" },
            ZipEntry { name: "b.png", data: b"world!" },
        ]);
        // Starts with Local File Header PK\x03\x04 and ends with EOCD PK\x05\x06
        assert_eq!(&zip[0..4], b"PK\x03\x04");
        assert_eq!(&zip[zip.len() - 22..zip.len() - 18], b"PK\x05\x06");
        assert!(!zip.windows(3).any(|w| w == b"../"));
    }

    #[test]
    fn serializes_valid_inspect_json() {
        let jpeg = build_synthetic_jpeg_with_exif_and_gps();
        let json = inspect_image_json(&jpeg);
        assert!(json.contains("\"format\":\"jpeg\""));
        assert!(json.contains("\"hasGps\":true"));
        assert!(json.contains("\"cameraMake\":\"Acme\""));
    }
}
