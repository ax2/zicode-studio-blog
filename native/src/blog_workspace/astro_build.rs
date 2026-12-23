//! Offline static Astro builds from the reviewed site and a separately selected toolchain.
#[cfg(test)]
#[path = "astro_build/tests.rs"]
mod tests;
#[path = "astro_build/windows.rs"]
mod windows;

use super::{
    hugo_build::Output,
    local_publish::{is_local_drive, open_regular, pinned, Manifest},
    site::{self, Layout},
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio_util::sync::CancellationToken;

pub(super) const ENGINE: &str = "Astro 5.16.6 / Bun 1.4.3 (Windows x64)";
const TOOL: &str = "blog_build_engine_unverified";
const CONFIG: &str = "blog_build_unsupported_config";
const CHANGED: &str = "blog_build_review_changed";
const DISK: &str = "blog_build_staging_failed";
const CANCELLED: &str = "blog_build_cancelled";
const DEPENDENCY: &str = "blog_build_dependency_unverified";
const BUN: &str = "095db4abae203d42f29fdec26da4a882fcde6333cdd84e40c0c7828c0cf543f6";
const LOCK: &str = "60e11541198eadf5ec16034e81dab08921a2480855fbab09863449273ca2ebd5";
const ASTRO: &str = "ad9d63961e451d8b377009b5970b53af140101f87d43c80bb8254c778ee7a91a";
const ESBUILD: &str = "cae1bbc86f4df800b01d99e28aea0a154b02243de6797e98f48a9b88a64a7be0";
const CLI_PATH: &str = "node_modules/astro/astro.js";
const ESBUILD_PATH: &str = "node_modules/@esbuild/win32-x64/esbuild.exe";
const CONFIG_NAME: &str = "astro.config.mjs";
const MANAGED_CONFIG_NAME: &str = ".studio-astro.config.mjs";
const MANAGED_CONFIG: &[u8] = include_bytes!("astro_build/managed-config.mjs");

#[derive(PartialEq, Eq)]
pub(super) struct Inputs {
    files: Manifest,
    tsconfig: Vec<u8>,
}

impl Inputs {
    pub(super) fn inspect(root: &Path) -> Result<Self, &'static str> {
        if !is_local_drive(root) {
            return Err("blog_build_local_required");
        }
        let _root = pinned(root).map_err(|_| CONFIG)?;
        let mut files = Manifest::empty();
        files
            .add_file(root, CONFIG_NAME, 256 * 1024)
            .map_err(|_| CONFIG)?;
        for other in [
            "astro.config.ts",
            "astro.config.js",
            "astro.config.mts",
            "astro.config.cjs",
        ] {
            if exists(&root.join(other))? {
                return Err(CONFIG);
            }
        }
        for directory in ["src", "public"] {
            let path = root.join(directory);
            if exists(&path)? {
                files.append(directory, Manifest::read(&path)?);
                files.check_limits()?;
            }
        }
        if !files.names().any(|path| path.starts_with("src/pages/"))
            || !files
                .names()
                .any(|path| path.starts_with("src/content/blog/"))
            || files.names().any(|path| path.split('/').any(is_private))
        {
            return Err(CONFIG);
        }
        let tsconfig_path = root.join("tsconfig.json");
        let tsconfig = if exists(&tsconfig_path)? {
            files
                .add_file(root, "tsconfig.json", 64 * 1024)
                .map_err(|_| CONFIG)?;
            let mut contents = Vec::new();
            open_regular(&tsconfig_path)
                .and_then(|file| file.take(64 * 1024 + 1).read_to_end(&mut contents))
                .map_err(|_| CONFIG)?;
            let value: serde_json::Value = serde_json::from_slice(&contents).map_err(|_| CONFIG)?;
            match value.as_object() {
                Some(map)
                    if map.len() == 1
                        && matches!(
                            map.get("extends").and_then(serde_json::Value::as_str),
                            Some(
                                "astro/tsconfigs/base"
                                    | "astro/tsconfigs/strict"
                                    | "astro/tsconfigs/strictest"
                            )
                        ) =>
                {
                    contents
                }
                _ => return Err(CONFIG),
            }
        } else {
            br#"{"extends":"astro/tsconfigs/strict"}"#.to_vec()
        };
        files.check_limits()?;
        Ok(Self { files, tsconfig })
    }

    pub(super) fn names(&self) -> Vec<String> {
        self.files.names().cloned().collect()
    }
}

fn exists(path: &Path) -> Result<bool, &'static str> {
    match path.symlink_metadata() {
        Ok(metadata) if !site::linked(&metadata) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        _ => Err(CONFIG),
    }
}

fn is_private(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name == ".env"
        || name.starts_with(".env.")
        || matches!(name.as_str(), ".npmrc" | ".git" | ".ssh" | "node_modules")
}

pub(super) struct Toolchain {
    root: PathBuf,
    dependencies: Manifest,
    pub(super) direct: bool,
}

impl Toolchain {
    pub(super) fn inspect(root: &Path, site: &Path) -> Result<Self, &'static str> {
        if !is_local_drive(root) || !root.is_absolute() {
            return Err(TOOL);
        }
        // Refuse a picker path that was routed through a junction or a symlink.
        let _selected = root
            .ancestors()
            .map(|path| crate::windows_directory::open(path, false))
            .collect::<io::Result<Vec<_>>>()
            .map_err(|_| TOOL)?;
        let root = fs::canonicalize(root).map_err(|_| TOOL)?;
        if root == site || root.starts_with(site) || site.starts_with(&root) {
            return Err(TOOL);
        }
        let _root = pinned(&root).map_err(|_| TOOL)?;
        check(
            &open_regular(&root.join("bun.exe")).map_err(|_| TOOL)?,
            BUN,
            128 * 1024 * 1024,
        )?;
        check(
            &open_regular(&root.join("bun.lock")).map_err(|_| DEPENDENCY)?,
            LOCK,
            1024 * 1024,
        )
        .map_err(|_| DEPENDENCY)?;
        let dependencies =
            Manifest::read_dependencies(&root.join("node_modules")).map_err(|_| DEPENDENCY)?;
        let _cli_parent = pinned(&root.join("node_modules/astro")).map_err(|_| DEPENDENCY)?;
        let _native_parent =
            pinned(&root.join("node_modules/@esbuild/win32-x64")).map_err(|_| DEPENDENCY)?;
        check(
            &open_regular(&root.join(CLI_PATH)).map_err(|_| DEPENDENCY)?,
            ASTRO,
            1024 * 1024,
        )
        .map_err(|_| DEPENDENCY)?;
        check(
            &open_regular(&root.join(ESBUILD_PATH)).map_err(|_| DEPENDENCY)?,
            ESBUILD,
            32 * 1024 * 1024,
        )
        .map_err(|_| DEPENDENCY)?;
        Ok(Self {
            root,
            dependencies,
            direct: false,
        })
    }

    pub(super) fn executable(&self) -> PathBuf {
        crate::process_command::working_directory(&self.root.join("bun.exe"))
    }

    pub(super) fn dependencies(&self) -> serde_json::Value {
        serde_json::json!({
            "root": crate::process_command::working_directory(&self.root.join("node_modules")),
            "files": self.dependencies.names().count(),
            "direct": self.direct,
            "treeSha256": self.dependencies.digest(),
            "lockSha256": LOCK
        })
    }
}

fn check(input: &fs::File, expected: &str, maximum: u64) -> Result<(), &'static str> {
    let mut digest = Sha256::new();
    let size = io::copy(&mut input.take(maximum + 1), &mut digest).map_err(|_| TOOL)?;
    if size > maximum || format!("{:x}", digest.finalize()) != expected {
        return Err(TOOL);
    }
    Ok(())
}

fn copy_checked(
    from: &Path,
    to: &Path,
    digest: &str,
    maximum: u64,
) -> Result<fs::File, &'static str> {
    let source = open_regular(from).map_err(|_| TOOL)?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .map_err(|_| DISK)?;
    if io::copy(&mut (&source).take(maximum + 1), &mut output).map_err(|_| DISK)? > maximum {
        return Err(TOOL);
    }
    drop(output);
    let staged = open_regular(to).map_err(|_| TOOL)?;
    check(&staged, digest, maximum)?;
    Ok(staged)
}

fn put_new(path: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| DISK)?;
    file.write_all(bytes).map_err(|_| DISK)
}

pub(super) fn ensure_layout(root: &Path) -> Result<(), String> {
    if Layout::at(root)? == Layout::Astro {
        Ok(())
    } else {
        Err(CONFIG.into())
    }
}

pub(super) async fn run(
    storage: PathBuf,
    site: PathBuf,
    inputs: Inputs,
    tools: Toolchain,
    draft: Option<super::site_preview::Draft>,
    cancel: CancellationToken,
) -> Result<Output, (&'static str, String)> {
    tokio::task::spawn_blocking(move || {
        run_blocking(&storage, &site, inputs, tools, draft, &cancel)
    })
    .await
    .map_err(|_| (DISK, String::new()))?
}

fn transfer_generated(
    generated: &Path,
    output: &Path,
    checkpoint: impl Fn() -> Result<(), &'static str>,
) -> Result<usize, &'static str> {
    checkpoint()?;
    let _generated = pinned(generated).map_err(|_| "blog_publish_output_invalid")?;
    let _output = pinned(output).map_err(|_| "blog_publish_output_invalid")?;
    let manifest = Manifest::read_generated(generated)?;
    if Manifest::read_generated(output)?.names().next().is_some() {
        return Err("blog_publish_output_invalid");
    }
    let files = manifest.names().count();
    manifest.copy_snapshot(generated, output, &checkpoint)?;
    checkpoint()?;
    if Manifest::read_generated(output)? != manifest {
        return Err("blog_publish_output_invalid");
    }
    Ok(files)
}
fn run_blocking(
    storage: &Path,
    site: &Path,
    inputs: Inputs,
    tools: Toolchain,
    draft: Option<super::site_preview::Draft>,
    cancel: &CancellationToken,
) -> Result<Output, (&'static str, String)> {
    let problem = |error| (error, String::new());
    let checkpoint = || {
        if cancel.is_cancelled() {
            Err(CANCELLED)
        } else {
            Ok(())
        }
    };
    checkpoint().map_err(problem)?;
    if Inputs::inspect(site).map_err(problem)? != inputs {
        return Err(problem(CHANGED));
    }
    let (storage, _storage) = crate::windows_directory::hold(storage).map_err(|_| problem(DISK))?;
    if !is_local_drive(&storage) || storage.starts_with(site) || storage.starts_with(&tools.root) {
        return Err(problem(DISK));
    }
    let stage = tempfile::Builder::new()
        .prefix(".zicode-astro-")
        .tempdir_in(storage)
        .map_err(|_| problem(DISK))?;
    let stage_path = crate::process_command::working_directory(stage.path());
    if stage_path.to_str().is_none() {
        return Err(problem(DISK));
    }
    let mut pinned_stage = pinned(stage.path()).map_err(|_| problem(DISK))?;
    let source = stage.path().join("source");
    let runtime = stage.path().join("runtime");
    let temp = stage.path().join("temp");
    let assets = stage.path().join("assets");
    let output = stage.path().join("public");
    let modules = source.join("node_modules");
    for directory in [&source, &runtime, &temp, &output, &modules, &assets] {
        fs::create_dir(directory).map_err(|_| problem(DISK))?;
        pinned_stage
            .push(crate::windows_directory::open(directory, false).map_err(|_| problem(DISK))?);
    }
    // Place reviewed public files directly in the managed publicDir. A directory
    // rename can fail while Windows is still inspecting newly created images.
    let (sources, public) = inputs.files.split_public();
    sources
        .copy_snapshot(site, &source, checkpoint)
        .map_err(problem)?;
    public
        .copy_snapshot(&site.join("public"), &assets, checkpoint)
        .map_err(problem)?;
    if let Some(draft) = draft {
        draft.apply(&source).map_err(problem)?;
    }
    if !sources.contains_path("tsconfig.json") {
        put_new(&source.join("tsconfig.json"), &inputs.tsconfig).map_err(problem)?;
    }
    let _tools = pinned(&tools.root).map_err(|_| problem(TOOL))?;
    let _source_modules =
        pinned(&tools.root.join("node_modules")).map_err(|_| problem(DEPENDENCY))?;
    tools
        .dependencies
        .copy_snapshot(&tools.root.join("node_modules"), &modules, checkpoint)
        .map_err(|error| {
            if error == CANCELLED {
                problem(error)
            } else {
                problem(DEPENDENCY)
            }
        })?;
    let bun_path = runtime.join("bun.exe");
    let bun = copy_checked(
        &tools.root.join("bun.exe"),
        &bun_path,
        BUN,
        128 * 1024 * 1024,
    )
    .map_err(problem)?;
    let lock = copy_checked(
        &tools.root.join("bun.lock"),
        &source.join("bun.lock"),
        LOCK,
        1024 * 1024,
    )
    .map_err(|_| problem(DEPENDENCY))?;
    let cli = open_regular(&source.join(CLI_PATH)).map_err(|_| problem(DEPENDENCY))?;
    check(&cli, ASTRO, 1024 * 1024).map_err(|_| problem(DEPENDENCY))?;
    let esbuild = open_regular(&source.join(ESBUILD_PATH)).map_err(|_| problem(DEPENDENCY))?;
    check(&esbuild, ESBUILD, 32 * 1024 * 1024).map_err(|_| problem(DEPENDENCY))?;
    put_new(&source.join(MANAGED_CONFIG_NAME), MANAGED_CONFIG).map_err(problem)?;
    put_new(
        &source.join("package.json"),
        br#"{"private":true,"type":"module","dependencies":{"astro":"5.16.6"}}"#,
    )
    .map_err(problem)?;
    let generated = source.join(".studio-output");
    if generated.exists() {
        return Err(problem(CHANGED));
    }
    let diagnostics = windows::run(
        &stage_path,
        &stage_path.join("runtime/bun.exe"),
        cancel,
        tools.direct,
    )?;
    checkpoint().map_err(problem)?;
    let files = transfer_generated(&generated, &output, checkpoint)
        .map_err(|error| (error, diagnostics.clone()))?;
    if !open_regular(&output.join("index.html"))
        .and_then(|file| file.metadata())
        .is_ok_and(|metadata| metadata.len() > 0)
    {
        return Err(("blog_build_no_homepage", diagnostics));
    }

    drop((bun, lock, cli, esbuild, pinned_stage));
    // Keep only validated generated files for the separate publication review.
    for directory in [&source, &runtime, &temp, &assets] {
        fs::remove_dir_all(directory).map_err(|_| (DISK, diagnostics.clone()))?;
    }
    Ok(Output {
        directory: Arc::new(stage),
        files,
        diagnostics,
    })
}
