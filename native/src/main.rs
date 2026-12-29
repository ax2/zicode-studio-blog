//! File worker. The site is fixed at process start, never selected by a web request.
#![allow(dead_code)]
mod assets;
mod catalog;
mod homepage;
mod image_usage;
mod media;
mod site;

use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead},
    path::Path,
};

#[cfg(windows)]
mod blog_workspace;
#[cfg(windows)]
mod github;
#[cfg(windows)]
mod process_command;
#[cfg(windows)]
mod process_tree;
#[cfg(windows)]
mod windows_directory;

fn file_layout(root: &Path, request: &Value) -> Result<site::Layout, String> {
    let layout = site::Layout::at(root)?;
    if request
        .get("collection")
        .is_some_and(|value| value != layout.collection())
    {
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
            Ok(
                json!({"root":"debug-site", "framework":layout.framework(), "paths":paths,
                "collection":layout.collection(), "collectionGuard":true,
                "catalog":catalog::summaries(root, layout, &paths),
                "defaultHomepage":homepage::inspect(root,layout),
                "changedPaths":[], "pendingPush":false, "gitAvailable":false,
                "homepagePicks":layout.resolve(root, "@homepagePicks", false).is_ok()}),
            )
        }
        "read" => Ok(json!(site::read(
            &file_layout(root, request)?.resolve(root, path, false)?
        )?)),
        "save" => {
            let text = request["text"].as_str().ok_or("blog_invalid_text")?;
            site::save_in(
                file_layout(root, request)?,
                root,
                path,
                text,
                request["expected"].as_str(),
            )?;
            Ok(json!(text))
        }
        "imageUsage" => image_usage::scan(root),
        "relatedAssets" => {
            let layout = file_layout(root, request)?;
            let mut images = assets::ArticleImages::default();
            for owner in request["owners"].as_array().ok_or("blog_invalid_path")? {
                let key = owner.as_str().ok_or("blog_invalid_path")?;
                if key != "@homepagePicks" && layout.resolve(root, key, true)?.exists() {
                    images.include(root, key)?;
                }
            }
            let mut included = Vec::new();
            for candidate in request["paths"].as_array().ok_or("blog_invalid_path")? {
                let name = candidate.as_str().ok_or("blog_invalid_path")?;
                if images.includes(name) {
                    assets::checked_size(root, name, true)?;
                    included.push(name);
                }
            }
            Ok(json!(included))
        }
        "listSchedules" | "listLocalPublications" => Ok(json!([])),
        _ => Err("This action requires Studio.".into()),
    }
}

fn main() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mode = args.next();
    if mode.as_deref() == Some(std::ffi::OsStr::new("--check-image")) {
        return media::check();
    }
    let temp;
    let root;
    #[cfg(windows)]
    let mut checkout = None;
    if mode.as_deref() == Some(std::ffi::OsStr::new("--workspace")) {
        let selected = args.next().ok_or(io::ErrorKind::InvalidInput)?;
        #[cfg(windows)]
        {
            checkout = Some(Path::new(&selected).canonicalize()?);
        }
        root = site::detect(Path::new(&selected))
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    } else {
        temp = tempfile::tempdir()?;
        root = temp.path().canonicalize()?;
        if mode.as_deref() == Some(std::ffi::OsStr::new("--acceptance")) {
            // Let the local test process seed the empty site before the first request.
            // Never take a caller-supplied folder or expose the directory via the web bridge.
            println!("{}", json!({"root": root}));
        } else {
            fs::create_dir_all(root.join(site::COLLECTION))?;
            fs::write(root.join("astro.config.mjs"), "")?;
            fs::write(
                root.join(site::COLLECTION).join("welcome.md"),
                include_str!("../../dev/welcome.md"),
            )?;
        }
    }
    #[cfg(windows)]
    let mut args = args.peekable();
    #[cfg(windows)]
    let github = mode.as_deref() == Some(std::ffi::OsStr::new("--workspace"))
        && args.next_if(|arg| arg == "--github").is_some();
    #[cfg(windows)]
    if github {
        github::bind_checkout(
            &root,
            checkout.as_deref().ok_or(io::ErrorKind::InvalidInput)?,
        )
        .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    }
    // Process startup only. Neither a request nor a failed isolated build can select direct execution.
    #[cfg(windows)]
    let direct = mode.as_deref() == Some(std::ffi::OsStr::new("--workspace"))
        && args.next_if(|arg| arg == "--astro-direct").is_some();
    #[cfg(windows)]
    let engine = if mode.as_deref() == Some(std::ffi::OsStr::new("--workspace")) {
        args.next().zip(args.next())
    } else {
        None
    };
    #[cfg(windows)]
    let runtime = (github || engine.is_some())
        .then(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
        })
        .transpose()?;
    #[cfg(windows)]
    let _active = runtime.as_ref().map(|r| r.enter());
    for line in io::stdin().lock().lines() {
        let result = serde_json::from_str(&line?)
            .map_err(|_| "invalid_request".to_string())
            .and_then(|request: Value| {
                #[cfg(windows)]
                if github
                    && request["action"]
                        .as_str()
                        .is_some_and(|action| action.starts_with("git"))
                {
                    return github::command(&root, &request);
                }
                #[cfg(windows)]
                if let Some((tool, storage)) = &engine {
                    if request["action"]
                        .as_str()
                        .is_some_and(|action| action.starts_with("engine"))
                    {
                        return blog_workspace::command(
                            &root,
                            Path::new(tool),
                            Path::new(storage),
                            direct,
                            &request,
                        );
                    }
                }
                handle(&root, &request)
            });
        println!(
            "{}",
            match result {
                Ok(data) => json!({"data": data}),
                Err(error) => json!({"error": error}),
            }
        );
    }
    #[cfg(windows)]
    blog_workspace::shutdown();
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
