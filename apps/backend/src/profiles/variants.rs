//! The WebP variants of a profile picture, re-encoded from the uploaded crop.

use std::io::Cursor;

use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Limits};

use crate::error::AppError;

/// Square edge lengths stored for every picture; the largest is also the upload size.
pub const VARIANT_SIZES: [u32; 5] = [32, 64, 128, 256, 512];
pub const UPLOAD_SIZE_PX: u32 = 512;
const INVALID_PICTURE: &str =
    "Profile picture must be a square JPEG, PNG or WebP image up to 512px.";
const WEBP_QUALITY: f32 = 80.0;

/// One encoded variant, ready to store.
pub struct Variant {
    pub size: u32,
    pub bytes: Vec<u8>,
}

/// `assertSquareImage`: a JPEG, PNG or WebP square of at most 512px, or the one validation error.
fn decode_square(source: &[u8]) -> Result<DynamicImage, AppError> {
    let invalid = || AppError::field(INVALID_PICTURE, "image");
    let mut reader = ImageReader::new(Cursor::new(source))
        .with_guessed_format()
        .map_err(|_| invalid())?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(UPLOAD_SIZE_PX);
    limits.max_image_height = Some(UPLOAD_SIZE_PX);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| invalid())?;
    if image.width() != image.height() {
        return Err(invalid());
    }
    Ok(image)
}

fn encode(image: &DynamicImage) -> Result<Vec<u8>, AppError> {
    let (width, height) = (image.width(), image.height());
    let encoded = if image.color().has_alpha() {
        let pixels = image.to_rgba8();
        webp::Encoder::from_rgba(&pixels, width, height).encode_simple(false, WEBP_QUALITY)
    } else {
        let pixels = image.to_rgb8();
        webp::Encoder::from_rgb(&pixels, width, height).encode_simple(false, WEBP_QUALITY)
    };
    encoded
        .map(|memory| memory.to_vec())
        .map_err(|_| AppError::internal("avatar encoding failed"))
}

/// Validates the crop and re-encodes it into every variant, never enlarging; the uploaded bytes are never stored.
pub async fn encode_variants(source: Vec<u8>) -> Result<Vec<Variant>, AppError> {
    tokio::task::spawn_blocking(move || {
        let image = decode_square(&source)?;
        VARIANT_SIZES
            .iter()
            .map(|&size| {
                let bytes = if size < image.width() {
                    encode(&image.resize_exact(size, size, FilterType::Lanczos3))?
                } else {
                    encode(&image)?
                };
                Ok(Variant { size, bytes })
            })
            .collect()
    })
    .await
    .map_err(AppError::internal)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn variants_are_square_webp_and_never_enlarged() {
        let mut png = Vec::new();
        DynamicImage::new_rgb8(64, 64)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let variants = encode_variants(png).await.unwrap();
        let edges: Vec<(u32, u32)> = variants
            .iter()
            .map(|variant| {
                let decoded = image::load_from_memory(&variant.bytes).unwrap();
                assert_eq!(&variant.bytes[8..12], b"WEBP");
                (variant.size, decoded.width())
            })
            .collect();
        assert_eq!(edges, [(32, 32), (64, 64), (128, 64), (256, 64), (512, 64)]);
        for bad in [b"hello".to_vec(), Vec::new()] {
            assert!(matches!(
                encode_variants(bad).await,
                Err(AppError::Validation { .. })
            ));
        }
    }
}
