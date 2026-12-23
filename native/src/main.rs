//! Isolated development host. Only the process-created site is addressable.
#![allow(dead_code)]
mod assets;
mod catalog;
mod homepage;
mod image_usage;
mod site;

use serde_json::{json, Value};
use std::{fs, io::{self, BufRead}, path::Path};

#[cfg(all(windows, test))]
mod process_command {
    use std::{path::{Path, PathBuf}, process::Command};
    pub fn new_command(name: &str) -> Command { Command::new(name) }
    pub fn working_directory(path: &Path) -> PathBuf {
        PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\"))
    }
}

fn file_layout(root: &Path, request: &Value) -> Result<site::Layout, String> {
    let layout = site::Layout::at(root)?;
    if request.get("collection").is_some_and(|value| value != layout.collection()) {
        return Err("blog_site_changed".into());
    }
    Ok(layout)
}

fn handle(root: &Path, request: &Value) -> Result<Value, String> {
    let path = request["path"].as_str().unwrap_or("");
    let action = request["action"].as_str().unwrap_or("");
    if !matches!(action, "list" | "choose" | "listSchedules") && request["site"] != "debug-site" {
        return Err("blog_site_changed".into());
    }
    match action {
        "list" | "choose" => {
            let layout = site::Layout::at(root)?;
            let paths = site::list(root)?;
            Ok(json!({"root":"debug-site", "framework":layout.framework(), "paths":paths,
                "collection":layout.collection(), "collectionGuard":true,
                "catalog":catalog::summaries(root, layout, &paths),
                "defaultHomepage":homepage::inspect(root,layout),
                "changedPaths":[], "pendingPush":false, "gitAvailable":false, "homepagePicks":false}))
        }
        "read" => Ok(json!(site::read(&file_layout(root, request)?.resolve(root, path, false)?)?)),
        "save" => {
            let text = request["text"].as_str().ok_or("blog_invalid_text")?;
            site::save_in(file_layout(root, request)?, root, path, text, request["expected"].as_str())?;
            Ok(json!(text))
        }
        "imageUsage" => image_usage::scan(root),
        "listSchedules" | "listLocalPublications" => Ok(json!([])),
        _ => Err("This action requires Studio.".into()),
    }
}

fn main() -> io::Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().canonicalize()?;
    if std::env::args().nth(1).as_deref() == Some("--acceptance") {
        // Let the local test process seed the empty site before the first request.
        // Never take a caller-supplied folder or expose the directory via the web bridge.
        println!("{}", json!({"root": root}));
    } else {
        fs::create_dir_all(root.join(site::COLLECTION))?;
        fs::write(root.join("astro.config.mjs"), "")?;
        fs::write(root.join(site::COLLECTION).join("welcome.md"), include_str!("../../dev/welcome.md"))?;
    }
    for line in io::stdin().lock().lines() {
        let result = serde_json::from_str(&line?).map_err(|_| "invalid_request".to_string())
            .and_then(|request| handle(&root, &request));
        println!("{}", match result {
            Ok(data) => json!({"data": data}),
            Err(error) => json!({"error": error}),
        });
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn rejects_a_new_hugo_collection_even_when_the_file_contents_match() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let first = root.join("content/blog/same.md");
    let second = root.join("content/posts/same.md");
    fs::write(root.join("hugo.toml"), "").unwrap();
    fs::create_dir_all(first.parent().unwrap()).unwrap();
    fs::write(&first, "same").unwrap();
    let list = || handle(root, &json!({"action": "list"})).unwrap();
    let mut request = json!({
        "action": "save", "site": "debug-site", "path": "same.md",
        "expected": "same", "text": "changed", "collection": list()["collection"],
    });
    assert_eq!(request["collection"], "content/blog");
    fs::create_dir_all(second.parent().unwrap()).unwrap();
    fs::write(&second, "same").unwrap();
    assert_eq!(list()["collection"], "content/posts");
    assert_eq!(handle(root, &request).unwrap_err(), "blog_site_changed");
    request["action"] = json!("read");
    assert_eq!(handle(root, &request).unwrap_err(), "blog_site_changed");
    assert_eq!(fs::read_to_string(&first).unwrap(), "same");
    assert_eq!(fs::read_to_string(&second).unwrap(), "same");
    request["action"] = json!("save");
    request["collection"] = list()["collection"].clone();
    handle(root, &request).unwrap();
    assert_eq!(fs::read_to_string(&first).unwrap(), "same");
    assert_eq!(fs::read_to_string(&second).unwrap(), "changed");
}
