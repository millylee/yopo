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
