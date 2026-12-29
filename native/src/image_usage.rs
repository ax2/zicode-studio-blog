use super::site;
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
    sync::LazyLock,
};

static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?i)(?:^|[\s("'=:,<]+)((?:/[^"'<>?#{},]*?|[^"'\s<>(){},]+?)\.(?:png|jpe?g|gif|svg|webp|avif|ico|bmp))(?:$|[?#"'\s),>])"#
).unwrap()
});
static DYNAMIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(?:src(?:set)?|poster|image|hero|cover|url|!\[.*?\]\()[^>\n]{0,160}(?:\{|\x60|<%|\s\+)"
).unwrap()
});

#[derive(Default)]
struct Report {
    images: BTreeSet<String>,
    uses: BTreeMap<String, BTreeSet<String>>,
    review: BTreeSet<String>,
    entries: usize,
    bytes: usize,
    hits: usize,
}

fn resolve(source: &str, url: &str, public: &str) -> Option<String> {
    if url.contains(':') || url.starts_with("//") {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(url)
        .decode_utf8()
        .ok()?;
    let mut parts = if decoded.starts_with('/') {
        vec![public]
    } else {
        source.rsplit_once('/')?.0.split('/').collect()
    };
    for part in decoded.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

impl Report {
    fn collect(
        &mut self,
        root: &Path,
        dir: &str,
        public: &str,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 24 {
            return Err("blog_file_too_large".into());
        }
        let path = site::checked(root, dir, false)?;
        for item in fs::read_dir(path).map_err(|_| "blog_read_failed")? {
            self.entries += 1;
            if self.entries > 20000 {
                return Err("blog_file_too_large".into());
            }
            let item = item.map_err(|_| "blog_read_failed")?;
            let name = item
                .file_name()
                .into_string()
                .map_err(|_| "blog_invalid_path")?;
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let key = format!("{dir}/{name}");
            let Ok(file) = site::checked(root, &key, false) else {
                self.review.insert(key);
                continue;
            };
            let meta = fs::symlink_metadata(&file).map_err(|_| "blog_read_failed")?;
            if site::linked(&meta) {
                self.review.insert(key);
                continue;
            }
            if meta.is_dir() {
                self.collect(root, &key, public, depth + 1)?;
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let ext = file
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            match ext.as_str() {
                "png" | "jpg" | "jpeg" | "svg" | "gif" | "webp" | "avif" | "ico" | "bmp" => {
                    self.images.insert(key);
                }
                "md" | "mdx" | "markdown" | "astro" | "html" | "css" | "scss" | "tsx" | "jsx"
                | "vue" | "svelte" | "js" | "ts" | "yaml" | "yml" | "toml" | "json" => {
                    let Ok(text) = site::read(&file) else {
                        self.review.insert(key);
                        continue;
                    };
                    self.bytes += text.len();
                    if self.bytes > 64 * 1024 * 1024 {
                        return Err("blog_file_too_large".into());
                    }
                    for (n, line) in text.lines().enumerate() {
                        let location = || format!("{key}:{}", n + 1);
                        // Every dynamic marker has one of these characters.
                        // A file link also needs a literal extension separator.
                        if line.contains(['{', '`', '<', '+']) && DYNAMIC.is_match(line) {
                            self.review.insert(location());
                        }
                        if self.review.len() > 10000 {
                            return Err("blog_file_too_large".into());
                        }
                        if !line.contains('.') {
                            continue;
                        }
                        for m in LINK.captures_iter(line) {
                            self.hits += 1;
                            if self.hits > 50000 {
                                return Err("blog_file_too_large".into());
                            }
                            let url = &m[1];
                            if let Some(path) = resolve(&key, url, public) {
                                self.uses.entry(path).or_default().insert(location());
                            }
                        }
                    }
                }
                _ => (),
            }
        }
        Ok(())
    }
}

pub(super) fn scan(root: &Path) -> Result<Value, String> {
    let (public, dirs): (&str, &[&str]) = match site::Layout::at(root)? {
        site::Layout::Astro => ("public", &["src", "public"]),
        site::Layout::Hugo(_) => (
            "static",
            &["content", "layouts", "assets", "static", "themes", "data"],
        ),
    };
    let mut report = Report::default();
    for dir in dirs {
        match fs::symlink_metadata(root.join(dir)) {
            Ok(meta) if !site::linked(&meta) && meta.is_dir() => {
                report.collect(root, dir, public, 0)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => {
                report.review.insert(dir.to_string());
            }
        }
    }
    let mut unused = Vec::new();
    let mut used = BTreeMap::new();
    for image in report.images {
        if let Some(sources) = report.uses.remove(&image) {
            used.insert(image, sources);
        } else {
            unused.push(image);
        }
    }
    Ok(json!({"unused":unused,"used":used,"review":report.review}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn write(root: &Path, key: &str, text: &str) {
        let p = root.join(key);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }
    #[test]
    fn astro_references_include_shared_draft_covers_and_templates() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        write(root, "astro.config.mjs", "");
        for name in ["shared.webp", "空 格.png", "x y.png", "free.jpg"] {
            write(root, &format!("public/{name}"), "original");
        }
        write(
            root,
            "src/content/blog/a.md",
            "---\ndraft: true\nheroImage: /shared.webp\n---",
        );
        write(
            root,
            "src/content/blog/b.md",
            "![x](/shared.webp?t=1)\n![y](</x y.png>)",
        );
        write(
            root,
            "src/layouts/base.astro",
            "<img src=\"/空%20格.png\">\n<img src={image}>",
        );
        let r = scan(root).unwrap();
        assert_eq!(r["unused"], json!(["public/free.jpg"]));
        assert_eq!(r["used"]["public/shared.webp"].as_array().unwrap().len(), 2);
        assert_eq!(r["review"], json!(["src/layouts/base.astro:2"]));
        assert_eq!(
            fs::read_to_string(root.join("public/free.jpg")).unwrap(),
            "original"
        );
    }
    #[test]
    fn hugo_bundle_and_static_paths_are_separate() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        write(root, "hugo.toml", "");
        write(
            root,
            "content/posts/index.md",
            "![a](./a.png)\n![b](https://outside.invalid/a.png)",
        );
        write(root, "content/posts/a.png", "");
        write(root, "static/a.png", "");
        write(
            root,
            "layouts/base.html",
            "<img src=\"{{ .Params.image }}\">",
        );
        let r = scan(root).unwrap();
        assert_eq!(r["unused"], json!(["static/a.png"]));
        assert_eq!(r["review"], json!(["layouts/base.html:1"]));
        assert_eq!(
            resolve("content/posts/index.md", "../../../outside.png", "static"),
            None
        );
    }
}
