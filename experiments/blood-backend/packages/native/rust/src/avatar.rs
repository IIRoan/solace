//! Pictures: the uploaded profile crop as stored WebP variants and an idea's fetched image as a small one, with the Rust API's crates and settings.

use std::io::Cursor;

use base64::Engine;
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Limits};

use crate::Outcome;

const VARIANT_SIZES: [u32; 5] = [32, 64, 128, 256, 512];
const UPLOAD_SIZE_PX: u32 = 512;
const WEBP_QUALITY: f32 = 80.0;

/// `Buffer.from(image, "base64")`: whitespace, URL-safe letters and missing padding are tolerated; garbage decodes to nothing.
const LENIENT_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

fn decode_upload(image: &[u8]) -> Vec<u8> {
    let normalized: Vec<u8> = image
        .iter()
        .filter(|byte| !byte.is_ascii_whitespace())
        .map(|byte| match byte {
            b'-' => b'+',
            b'_' => b'/',
            other => *other,
        })
        .collect();
    LENIENT_BASE64.decode(normalized).unwrap_or_default()
}

/// A JPEG, PNG or WebP square of at most 512px.
fn decode_square(source: &[u8]) -> Option<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(source)).with_guessed_format().ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(UPLOAD_SIZE_PX);
    limits.max_image_height = Some(UPLOAD_SIZE_PX);
    reader.limits(limits);
    reader.decode().ok().filter(|image| image.width() == image.height())
}

fn encode(image: &DynamicImage) -> Outcome {
    let (width, height) = (image.width(), image.height());
    let encoded = if image.color().has_alpha() {
        webp::Encoder::from_rgba(&image.to_rgba8(), width, height).encode_simple(false, WEBP_QUALITY)
    } else {
        webp::Encoder::from_rgb(&image.to_rgb8(), width, height).encode_simple(false, WEBP_QUALITY)
    };
    encoded.map(|memory| memory.to_vec()).map_err(|_| "avatar encoding failed".into())
}

/// Every variant, never enlarged, each after its size and length as little-endian `u32`s; `invalid` for anything but a square picture.
pub fn variants(input: &[u8]) -> Outcome {
    let image = decode_square(&decode_upload(input)).ok_or("invalid")?;
    let mut out = Vec::new();
    for size in VARIANT_SIZES {
        let bytes = if size < image.width() {
            encode(&image.resize_exact(size, size, FilterType::Lanczos3))?
        } else {
            encode(&image)?
        };
        let length = u32::try_from(bytes.len()).map_err(|_| "avatar encoding failed")?;
        out.extend(size.to_le_bytes());
        out.extend(length.to_le_bytes());
        out.extend(bytes);
    }
    Ok(out)
}

/// The longest side an idea's fetched image may have.
const IMAGE_MAX_SIDE: u32 = 8000;
/// Each step is tried in turn until the picture fits the budget: a share of the size and a WebP quality.
const IMAGE_STEPS: [(u32, f32); 3] = [(4, 78.0), (3, 72.0), (2, 65.0)];

/// A fetched image within `width`×`height` as a WebP `data:` URL of at most `budget` characters, which also drops its metadata.
///
/// The input is those three numbers as little-endian `u32`s, then the image.
pub fn shrink(input: &[u8]) -> Outcome {
    let (numbers, source) = input.split_at_checked(12).ok_or("invalid")?;
    let number = |at: usize| u32::from_le_bytes([numbers[at], numbers[at + 1], numbers[at + 2], numbers[at + 3]]);
    let (width, height, budget) = (number(0), number(4), number(8) as usize);
    let mut reader = ImageReader::new(Cursor::new(source)).with_guessed_format().map_err(|_| "invalid")?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(IMAGE_MAX_SIDE);
    limits.max_image_height = Some(IMAGE_MAX_SIDE);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| "invalid")?;
    IMAGE_STEPS
        .into_iter()
        .find_map(|(quarters, quality)| {
            webp_url(&decoded, width * quarters / 4, height * quarters / 4, quality).filter(|url| url.len() <= budget)
        })
        .map(String::into_bytes)
        .ok_or_else(|| "too detailed".into())
}

fn webp_url(decoded: &DynamicImage, width: u32, height: u32, quality: f32) -> Option<String> {
    let resized;
    let image = if decoded.width() > width || decoded.height() > height {
        resized = decoded.resize(width, height, FilterType::Lanczos3);
        &resized
    } else {
        decoded
    };
    let pixels = image.to_rgb8();
    let encoded = webp::Encoder::from_rgb(&pixels, pixels.width(), pixels.height()).encode_simple(false, quality).ok()?;
    Some(format!("data:image/webp;base64,{}", base64::engine::general_purpose::STANDARD.encode(&*encoded)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(image: DynamicImage) -> Vec<u8> {
        let mut bytes = Vec::new();
        image.write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
        bytes
    }

    fn shrunk(source: &[u8], budget: u32) -> Result<(u32, u32), String> {
        let mut input = [720_u32.to_le_bytes(), 1080_u32.to_le_bytes(), budget.to_le_bytes()].concat();
        input.extend(source);
        let url = String::from_utf8(shrink(&input)?).unwrap();
        assert!(url.len() <= budget as usize);
        let encoded = url.strip_prefix("data:image/webp;base64,").unwrap();
        let decoded = image::load_from_memory(&base64::engine::general_purpose::STANDARD.decode(encoded).unwrap()).unwrap();
        Ok((decoded.width(), decoded.height()))
    }

    #[test]
    fn fetched_images_shrink_to_a_sharp_webp_and_garbage_is_dropped() {
        assert_eq!(shrunk(&png(DynamicImage::new_rgb8(1200, 1800)), 280_000), Ok((720, 1080)));
        assert_eq!(shrunk(&png(DynamicImage::new_rgb8(64, 48)), 280_000), Ok((64, 48)));
        assert_eq!(shrunk(b"not an image", 280_000), Err("invalid".into()));
        assert_eq!(shrink(b"short"), Err("invalid".into()));
    }

    #[test]
    fn a_picture_too_detailed_for_the_budget_is_made_smaller() {
        let mut noisy = image::RgbImage::new(1200, 1800);
        for (x, y, pixel) in noisy.enumerate_pixels_mut() {
            let seed = x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503);
            *pixel = image::Rgb([(seed >> 3) as u8, (seed >> 11) as u8, (seed >> 19) as u8]);
        }
        let source = png(DynamicImage::ImageRgb8(noisy));
        let full = webp_url(&image::load_from_memory(&source).unwrap(), 720, 1080, 78.0).unwrap();
        assert_eq!(shrunk(&source, full.len() as u32 - 1), Ok((540, 810)));
        assert_eq!(shrunk(&source, 100), Err("too detailed".into()));
    }

    #[test]
    fn uploads_decode_like_node_buffers() {
        assert_eq!(decode_upload(b"aGVs\nbG8"), b"hello");
        assert_eq!(decode_upload(b"-_8="), [0xfb, 0xff]);
        assert!(decode_upload(b"!!!!").is_empty());
    }

    #[test]
    fn variants_are_square_webp_and_never_enlarged() {
        let crop = png(DynamicImage::new_rgb8(64, 64));
        let framed = variants(base64::engine::general_purpose::STANDARD.encode(crop).as_bytes()).unwrap();
        let (mut at, mut edges) = (0, Vec::new());
        while at < framed.len() {
            let number = |from: usize| u32::from_le_bytes(framed[from..from + 4].try_into().unwrap());
            let (size, length) = (number(at), number(at + 4) as usize);
            let bytes = &framed[at + 8..at + 8 + length];
            assert_eq!(&bytes[8..12], b"WEBP");
            edges.push((size, image::load_from_memory(bytes).unwrap().width()));
            at += 8 + length;
        }
        assert_eq!(edges, [(32, 32), (64, 64), (128, 64), (256, 64), (512, 64)]);
        assert_eq!(variants(b"aGVsbG8="), Err("invalid".into()));
    }
}
