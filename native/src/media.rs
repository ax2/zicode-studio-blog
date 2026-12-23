//! Decode only the local raster formats supported by the editor. No files are opened.
use image::{ImageFormat, ImageReader, Limits};
use std::io::{self, Cursor, Read};

fn validate(bytes: &[u8]) -> Option<&'static str> {
    let kind = image::guess_format(bytes).ok()?;
    let extension = match kind {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpg",
        ImageFormat::WebP => "webp",
        _ => return None,
    };
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), kind);
    reader.limits(limits);
    reader.decode().ok()?;
    Some(extension)
}

pub(super) fn check() -> io::Result<()> {
    const MAX: u64 = 8 * 1024 * 1024;
    let mut bytes = Vec::new();
    io::stdin().take(MAX + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 <= MAX {
        if let Some(extension) = validate(&bytes) {
            println!("{extension}");
        }
    }
    Ok(())
}
