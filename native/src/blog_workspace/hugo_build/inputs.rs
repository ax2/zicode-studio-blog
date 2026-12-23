//! Only a reviewed Hugo configuration and ordinary local site files enter the build snapshot.
use crate::blog_workspace::local_publish::{is_local_drive, open_regular, pinned, Manifest};
use serde_json::{Map, Value};
use std::{fs, io::Read, path::Path};

const ALLOWED_TOP_LEVEL: &[&str] = &[
    "baseurl",
    "defaultcontentlanguage",
    "enablerobotstxt",
    "hascjklanguage",
    "languagecode",
    "locale",
    "params",
    "summarylength",
    "taxonomies",
    "timezone",
    "title",
];
const SOURCE_DIRECTORIES: &[&str] = &[
    "archetypes",
    "assets",
    "content",
    "data",
    "i18n",
    "layouts",
    "static",
];
const CONFIG_NAMES: &[&str] = &["hugo.json", "hugo.toml", "hugo.yaml", "hugo.yml"];
const DISALLOWED_ROOTS: &[&str] = &[
    "config",
    "themes",
    "go.mod",
    "go.sum",
    "_vendor",
    "theme.toml",
];
const MAX_CONFIG_BYTES: u64 = 256 * 1024;
const CONFIG: &str = "blog_build_unsupported_config";

#[derive(PartialEq, Eq)]
pub(super) struct Inputs {
    pub config_name: String,
    pub config: Vec<u8>,
    pub files: Manifest,
}

impl Inputs {
    pub(super) fn inspect(site: &Path) -> Result<Self, &'static str> {
        if !is_local_drive(site) {
            return Err("blog_build_local_required");
        }
        let _root = pinned(site).map_err(|_| CONFIG)?;
        for name in DISALLOWED_ROOTS {
            if exists(&site.join(name))? {
                return Err(CONFIG);
            }
        }
        let mut configurations =
            CONFIG_NAMES
                .iter()
                .filter_map(|name| match exists(&site.join(name)) {
                    Ok(false) => None,
                    Ok(true) => Some(Ok(*name)),
                    Err(error) => Some(Err(error)),
                });
        let name = configurations.next().ok_or(CONFIG)??;
        if configurations.next().is_some() || !matches!(name, "hugo.json" | "hugo.toml") {
            return Err(CONFIG);
        }
        let mut bytes = Vec::new();
        open_regular(&site.join(name))
            .and_then(|file| file.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|_| CONFIG)?;
        if bytes.len() as u64 > MAX_CONFIG_BYTES {
            return Err(CONFIG);
        }
        let config = if name == "hugo.toml" {
            toml::from_str(std::str::from_utf8(&bytes).map_err(|_| CONFIG)?).map_err(|_| CONFIG)?
        } else {
            serde_json::from_slice(&bytes).map_err(|_| CONFIG)?
        };
        let config = checked_config(config)?;
        let mut files = Manifest::empty();
        for name in SOURCE_DIRECTORIES {
            let directory = site.join(name);
            if exists(&directory)? {
                let _directory = pinned(&directory).map_err(|_| CONFIG)?;
                files.append(name, Manifest::read(&directory)?);
                files.check_limits()?;
            }
        }
        if !files.names().any(|name| name.starts_with("layouts/")) {
            return Err(CONFIG);
        }
        Ok(Self {
            config_name: name.into(),
            config,
            files,
        })
    }
}

fn exists(path: &Path) -> Result<bool, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !super::super::site::linked(&metadata) => Ok(true),
        Ok(_) => Err(CONFIG),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(CONFIG),
    }
}

fn checked_config(value: Value) -> Result<Vec<u8>, &'static str> {
    let Value::Object(input) = value else {
        return Err(CONFIG);
    };
    let mut parsed = Map::new();
    for (key, value) in input {
        let normalized = key.to_ascii_lowercase();
        if !ALLOWED_TOP_LEVEL.contains(&normalized.as_str()) || parsed.contains_key(&normalized) {
            return Err(CONFIG);
        }
        parsed.insert(normalized, value);
    }
    serde_json::to_vec(&parsed).map_err(|_| CONFIG)
}
