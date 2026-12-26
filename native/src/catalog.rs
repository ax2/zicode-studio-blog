use super::site;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use yaml_rust2::{
    parser::{Event, Parser},
    Yaml, YamlLoader,
};

#[derive(Serialize)]
pub(super) struct Summary {
    title: String,
    #[serde(rename = "pubDate", skip_serializing_if = "Option::is_none")]
    date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(rename = "heroImage", skip_serializing_if = "Option::is_none")]
    hero_image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    column: Option<String>,
    categories: Vec<String>,
    tags: Vec<String>,
    #[serde(rename = "urlSlug")]
    url_slug: Option<String>,
    #[serde(rename = "customUrl", skip_serializing_if = "Option::is_none")]
    custom_url: Option<String>,
    draft: bool,
    pinned: bool,
    recommended: bool,
    offline: bool,
}

fn strings(value: &Yaml) -> Vec<String> {
    if let Some(s) = value.as_str() {
        return vec![s.to_owned()];
    }
    value
        .as_vec()
        .into_iter()
        .flatten()
        .filter_map(Yaml::as_str)
        .map(str::to_owned)
        .collect()
}

pub(super) fn metadata(reader: impl Read) -> Option<Yaml> {
    let mut lines = BufReader::new(reader.take(16 * 1024)).lines();
    if lines
        .next()?
        .ok()?
        .trim_start_matches('\u{feff}')
        .trim_end()
        != "---"
    {
        return None;
    }
    let mut header = String::new();
    loop {
        let line = lines.next()?.ok()?;
        if line.trim_end() == "---" {
            break;
        }
        header.push_str(&line);
        header.push('\n');
    }
    // Directory scans should never expand aliases or deeply nested metadata.
    let mut parser = Parser::new_from_str(&header);
    let mut depth = 0usize;
    loop {
        match parser.next_token().ok()?.0 {
            Event::Alias(_) => return None,
            Event::SequenceStart(..) | Event::MappingStart(..) => {
                depth += 1;
                if depth > 32 {
                    return None;
                }
            }
            Event::SequenceEnd | Event::MappingEnd => depth = depth.checked_sub(1)?,
            Event::StreamEnd => break,
            _ => {}
        }
    }
    YamlLoader::load_from_str(&header).ok()?.into_iter().next()
}

fn summary(file: File, layout: site::Layout) -> Option<Summary> {
    let doc = metadata(file)?;
    let (primary, fallback) = match layout {
        site::Layout::Astro => ("permalink", "url"),
        site::Layout::Hugo(_) => ("url", "permalink"),
    };
    Some(Summary {
        title: doc["title"].as_str()?.to_owned(),
        date: doc[if layout == site::Layout::Astro { "pubDate" } else { "date" }]
            .as_str().map(str::to_owned),
        description: doc["description"].as_str().map(str::to_owned),
        hero_image: doc["heroImage"].as_str().map(str::to_owned),
        lang: doc["lang"].as_str().map(str::to_owned),
        column: doc["column"].as_str().map(str::to_owned),
        categories: strings(&doc[layout.category_field()]),
        tags: strings(&doc["tags"]),
        url_slug: doc["urlSlug"]
            .as_str()
            .or_else(|| doc["slug"].as_str())
            .map(str::to_owned),
        custom_url: doc[primary]
            .as_str()
            .or_else(|| doc[fallback].as_str())
            .map(|value| value.trim().to_owned()),
        draft: doc["draft"].as_bool() == Some(true),
        pinned: doc["pinned"].as_bool() == Some(true),
        recommended: doc["featured"].as_bool() == Some(true)
            || doc["recommended"].as_bool() == Some(true),
        offline: doc["offline"].as_bool() == Some(true)
            || matches!(doc["status"].as_str(), Some("offline" | "unpublished")),
    })
}

pub(super) fn summaries(
    root: &Path,
    layout: site::Layout,
    paths: &[String],
) -> BTreeMap<String, Summary> {
    paths
        .iter()
        .filter_map(|key| {
            let file = File::open(layout.resolve(root, key, false).ok()?).ok()?;
            Some((key.clone(), summary(file, layout)?))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, Write};

    #[test]
    fn reads_each_frameworks_custom_url_without_replacing_the_slug() {
        for (layout, url) in [
            (site::Layout::Astro, "/astro.html"),
            (site::Layout::Hugo("content/post"), "/hugo/"),
        ] {
            let mut file = tempfile::tempfile().unwrap();
            file.write_all(b"---\ntitle: Page\nslug: page\npermalink: /astro.html\nurl: /hugo/\n---\n").unwrap();
            file.rewind().unwrap();
            let found = summary(file, layout).unwrap();
            assert_eq!(found.custom_url.as_deref(), Some(url));
            assert_eq!(found.url_slug.as_deref(), Some("page"));
        }
    }

    #[test]
    fn keeps_translation_language_separate_from_its_shared_slug() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"---\ntitle: Page\nlang: en\nslug: page-en\nurlSlug: page\ndraft: true\n---\n").unwrap();
        file.rewind().unwrap();
        let found = summary(file, site::Layout::Astro).unwrap();
        assert_eq!(found.lang.as_deref(), Some("en"));
        assert_eq!(found.url_slug.as_deref(), Some("page"));
        assert!(found.draft);
    }

    #[test]
    fn reads_multiline_metadata_without_processing_the_body() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(
            b"---\r\ntitle: 'A: B'\r\ncategory: Docs\r\ntags:\r\n  - test\r\nslug: a-b\r\ndraft: true\r\npinned: true\r\nfeatured: true\r\nstatus: offline\r\n---\r\n\xff",
        )
        .unwrap();
        file.rewind().unwrap();
        let found = summary(file, site::Layout::Astro).unwrap();
        assert_eq!(found.title, "A: B");
        assert_eq!(found.categories, ["Docs"]);
        assert_eq!(found.tags, ["test"]);
        assert_eq!(found.url_slug.as_deref(), Some("a-b"));
        assert!(found.draft && found.pinned && found.recommended && found.offline);
    }
}
