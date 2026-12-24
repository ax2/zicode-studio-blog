use super::site;
use std::{fs, path::Path};

const MAX_DRAFT_BYTES: usize = 8 * 1024 * 1024;

pub(super) struct Draft {
    relative: String,
    text: String,
    new: bool,
}

impl Draft {
    pub(super) fn inspect(
        root: &Path,
        path: Option<&str>,
        text: Option<String>,
        expected: Option<&str>,
    ) -> Result<Self, String> {
        let path = path
            .filter(|path| path.ends_with(".md"))
            .ok_or("blog_site_preview_markdown_only")?;
        let text = text
            .filter(|text| !text.is_empty())
            .ok_or("blog_invalid_path")?;
        if text.len() > MAX_DRAFT_BYTES {
            return Err("blog_file_too_large".into());
        }
        let new = expected.is_none();
        let layout = site::Layout::at(root)?;
        let target = layout.resolve(root, path, new)?;
        if match expected {
            Some(expected) => site::read(&target)? != expected,
            None => target.exists(),
        } {
            return Err("blog_file_changed".into());
        }
        Ok(Self {
            relative: layout.relative(path)?,
            text,
            new,
        })
    }

    pub(super) fn relative(&self) -> &str {
        &self.relative
    }

    pub(super) fn apply(&self, staged_source: &Path) -> Result<(), &'static str> {
        let file = site::checked(staged_source, &self.relative, self.new)
            .map_err(|_| "blog_build_review_changed")?;
        if self.new {
            fs::create_dir_all(file.parent().ok_or("blog_invalid_path")?)
                .map_err(|_| "blog_build_staging_failed")?;
        }
        site::replace(&file, self.text.as_bytes(), self.new)
            .map_err(|_| "blog_build_staging_failed")
    }
}
