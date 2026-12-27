//! All persisted images are freshly encoded, bounded raster thumbnails.
use super::hash;
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use rusqlite::{Connection, OptionalExtension, params};
use std::io::Cursor;

const MAX_INPUT: usize = 4 * 1024 * 1024;
const MAX_OUTPUT: usize = 100_000;

pub(super) fn upload(value: &str, icon: bool) -> Result<Vec<u8>> {
    let (header, encoded) = value.split_once(',').context("请选择图片")?;
    let format = match header {
        "data:image/png;base64" => ImageFormat::Png,
        "data:image/jpeg;base64" => ImageFormat::Jpeg,
        "data:image/webp;base64" => ImageFormat::WebP,
        _ => bail!("仅支持 PNG、JPEG 和 WebP 图片"),
    };
    ensure!(encoded.len() <= MAX_INPUT.div_ceil(3) * 4, "上传图片过大");
    let bytes = STANDARD.decode(encoded).context("图片编码无效")?;
    ensure!(bytes.len() <= MAX_INPUT, "上传图片过大");
    thumbnail(&bytes, format, icon).context("图片无效或尺寸过大")
}

pub(super) fn thumbnail(bytes: &[u8], format: ImageFormat, icon: bool) -> Result<Vec<u8>> {
    ensure!(image::guess_format(bytes)? == format, "图片格式不符");
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoder = reader.into_decoder()?;
    let (w, h) = decoder.dimensions();
    ensure!(
        w > 0
            && h > 0
            && u64::from(w) * u64::from(h) <= 12_000_000
            && decoder.total_bytes() <= 64 * 1024 * 1024,
        "图片尺寸过大"
    );
    let mut frame = DynamicImage::from_decoder(decoder)?;
    let (mut width, mut height) = if icon { (96, 96) } else { (480, 300) };
    loop {
        if frame.width() > width || frame.height() > height {
            frame = frame.thumbnail(width, height);
        }
        let mut out = Cursor::new(Vec::new());
        if frame.color().has_alpha() {
            DynamicImage::ImageRgba8(frame.to_rgba8()).write_to(&mut out, ImageFormat::Png)?;
        } else {
            DynamicImage::ImageRgb8(frame.to_rgb8()).write_to(&mut out, ImageFormat::Jpeg)?;
        }
        if out.get_ref().len() <= MAX_OUTPUT {
            return Ok(out.into_inner());
        }
        width /= 2;
        height /= 2;
        ensure!(width > 0 && height > 0, "无法生成缩略图");
    }
}

pub(super) fn put(db: &Connection, bytes: &[u8]) -> Result<String> {
    let key = hash(bytes);
    db.execute(
        "INSERT INTO navigation_assets(key,data) VALUES(?,?)
        ON CONFLICT(key) DO UPDATE SET data=excluded.data WHERE data!=excluded.data",
        params![key, bytes],
    )?;
    Ok(key)
}

pub(super) fn data_url(bytes: &[u8]) -> Option<String> {
    let kind = match image::guess_format(bytes).ok()? {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpeg",
        _ => return None,
    };
    Some(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    ))
}

// Missing or corrupted blobs must not make unrelated bookmarks unreadable.
pub(super) fn get(db: &Connection, key: &str) -> Result<Option<String>> {
    let data: Option<Vec<u8>> = db
        .query_row(
            "SELECT data FROM navigation_assets WHERE key=? AND length(data) BETWEEN 1 AND ?",
            params![key, MAX_OUTPUT],
            |row| row.get(0),
        )
        .optional()?;
    Ok(data
        .filter(|data| hash(data) == key)
        .and_then(|bytes| data_url(&bytes)))
}

// Archives may contain only our own static thumbnails, never original uploads.
// Compare a freshly encoded PNG exactly. A second JPEG encoding is lossy, so
// require the exact generated JFIF header/tables through the single SOS,
// byte stuffing in the entropy stream and no trailing data after EOI.
pub(super) fn validate_archive(bytes: &[u8], icon: bool) -> Result<()> {
    ensure!((1..=MAX_OUTPUT).contains(&bytes.len()), "缩略图体积无效");
    let format = image::guess_format(bytes)?;
    ensure!(
        matches!(format, ImageFormat::Png | ImageFormat::Jpeg),
        "仅支持 PNG 或 JPEG 缩略图"
    );
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_alloc = Some(4 * 1024 * 1024);
    limits.max_image_width = Some(if icon { 96 } else { 480 });
    limits.max_image_height = Some(if icon { 96 } else { 300 });
    reader.limits(limits);
    let frame = reader.decode()?;
    let mut out = Cursor::new(Vec::new());
    frame.write_to(&mut out, format)?;
    let reference = out.into_inner();
    if format == ImageFormat::Png {
        ensure!(bytes == reference, "PNG 缩略图不是标准静态编码");
    } else {
        let end = reference
            .windows(4)
            .position(|w| w == [0xff, 0xda, 0, 12])
            .context("JPEG 扫描头无效")?
            + 14;
        let scan = bytes
            .strip_prefix(reference.get(..end).context("JPEG 头无效")?)
            .and_then(|s| s.strip_suffix(&[0xff, 0xd9]))
            .context("JPEG 缩略图格式无效")?;
        ensure!(
            !scan.is_empty()
                && scan.last() != Some(&0xff)
                && scan.windows(2).all(|w| w[0] != 0xff || w[1] == 0),
            "JPEG 含多余数据"
        );
    }
    Ok(())
}

pub(super) fn collect_unused(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM navigation_assets WHERE key NOT IN (
        SELECT icon FROM navigation_cards WHERE icon IS NOT NULL
        UNION SELECT cover FROM navigation_cards WHERE cover IS NOT NULL
        UNION SELECT asset FROM navigation_cache WHERE asset IS NOT NULL
    )",
        [],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_thumbnails_are_static_bounded_and_stable() -> Result<()> {
        let mut jpeg = Cursor::new(Vec::new());
        let rgb = image::RgbImage::from_fn(340, 180, |x, y| {
            image::Rgb([x as u8, y as u8, (x * y) as u8])
        });
        DynamicImage::ImageRgb8(rgb).write_to(&mut jpeg, ImageFormat::Jpeg)?;
        let mut bytes = thumbnail(jpeg.get_ref(), ImageFormat::Jpeg, false)?;
        validate_archive(&bytes, false)?;
        assert!(validate_archive(&bytes, true).is_err());
        bytes.push(0);
        assert!(validate_archive(&bytes, false).is_err());
        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(80, 80).write_to(&mut png, ImageFormat::Png)?;
        let mut bytes = thumbnail(png.get_ref(), ImageFormat::Png, true)?;
        validate_archive(&bytes, true)?;
        bytes.extend_from_slice(b"<svg/>");
        assert!(validate_archive(&bytes, false).is_err());
        Ok(())
    }
}
