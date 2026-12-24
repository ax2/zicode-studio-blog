use super::super::local_publish::{is_local_drive, open_regular, pinned, Manifest};
use super::inputs::Inputs;
use super::Output;
use crate::{process_command, process_tree};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};
use tokio_util::sync::CancellationToken;

pub(super) const ENGINE: &str = "Hugo 0.170.1 (Windows x64)";
const OFFICIAL_SHA256: &str = "0fb27c5679f06304bc9ce1ede0e62d1633c33966747c07aa2f3cb9664eef830c";
const MAX_ENGINE_BYTES: u64 = 96 * 1024 * 1024;
const OUTPUT_LIMIT: usize = 24 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(120);
pub(super) const CANCELLED: &str = "blog_build_cancelled";
pub(super) const CHANGED: &str = "blog_build_review_changed";
const DISK: &str = "blog_build_staging_failed";
const TOOL: &str = "blog_build_engine_unverified";

pub(super) fn engine_bytes(exe: &Path) -> Result<Vec<u8>, &'static str> {
    if !is_local_drive(exe) {
        return Err(TOOL);
    }
    let _parent = pinned(exe.parent().ok_or(TOOL)?).map_err(|_| TOOL)?;
    engine_image(&open_regular(exe).map_err(|_| TOOL)?)
}

pub(super) fn engine_image(file: &fs::File) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    file.take(MAX_ENGINE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| TOOL)?;
    if bytes.len() as u64 > MAX_ENGINE_BYTES
        || format!("{:x}", Sha256::digest(&bytes)) != OFFICIAL_SHA256
    {
        return Err(TOOL);
    }
    Ok(bytes)
}

pub(super) struct Workspace {
    _directory_handles: Vec<fs::File>,
    root: Arc<tempfile::TempDir>,
}

impl Workspace {
    fn stage(
        storage: &Path,
        root: &Path,
        engine: &Path,
        review: &Inputs,
        draft: Option<&crate::blog_workspace::site_preview::Draft>,
        cancel: &CancellationToken,
    ) -> Result<Self, &'static str> {
        let changed = Inputs::inspect(root).map_err(|_| CHANGED)? != *review;
        if changed {
            return Err(CHANGED);
        }
        let engine = engine_bytes(engine)?;
        let checkpoint = || {
            if cancel.is_cancelled() {
                Err(CANCELLED)
            } else {
                Ok(())
            }
        };
        checkpoint()?;
        let (storage, _storage_handles) =
            crate::windows_directory::hold(storage).map_err(|_| DISK)?;
        if !is_local_drive(&storage) {
            return Err(DISK);
        }
        let stage = Arc::new(
            tempfile::Builder::new()
                .prefix(".zicode-hugo-")
                .tempdir_in(storage)
                .map_err(|_| DISK)?,
        );
        let mut handles = pinned(stage.path()).map_err(|_| DISK)?;
        let source = stage.path().join("source");
        let runtime = stage.path().join("runtime");
        for directory in [&source, &runtime] {
            fs::create_dir(directory).map_err(|_| DISK)?;
            handles.push(crate::windows_directory::open(directory, false).map_err(|_| DISK)?);
        }
        review.files.copy_pinned(root, &source, checkpoint)?;
        if let Some(draft) = draft {
            draft.apply(&source)?;
        }
        write_new(&source.join("hugo.json"), &review.config)?;
        write_new(&runtime.join("hugo.exe"), &engine)?;
        drop(engine);
        let executable = open_regular(&runtime.join("hugo.exe")).map_err(|_| TOOL)?;
        drop(engine_image(&executable)?);
        handles.push(executable);
        checkpoint()?;
        Ok(Self {
            root: stage,
            _directory_handles: handles,
        })
    }

    fn command(&self) -> std::process::Command {
        let stage = process_command::working_directory(self.root.path());
        let source = stage.join("source");
        let runtime = stage.join("runtime");
        let mut command = process_command::new_command(runtime.join("hugo.exe"));
        command
            .current_dir(&source)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()),
            )
            .env("TMP", &runtime)
            .env("TEMP", &runtime)
            .env("HUGO_SECURITY_EXEC_ALLOW", "none")
            .env("HUGO_SECURITY_EXEC_OSENV", "none")
            .env("HUGO_SECURITY_FUNCS_GETENV", "none")
            .env("HUGO_SECURITY_HTTP_URLS", "none")
            .env("HUGO_SECURITY_HTTP_METHODS", "none")
            .env("HUGO_SECURITY_HTTP_PROXYFROMENVIRONMENT", "false")
            .env("GOPROXY", "off")
            .env("GOSUMDB", "off")
            .arg("--source")
            .arg(&source)
            .arg("--config")
            .arg(source.join("hugo.json"))
            .args(["--configDir", "empty-config", "--noBuildLock"])
            .arg("--destination")
            .arg(stage.join("public"))
            .arg("--cacheDir")
            .arg(runtime.join("cache"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        process_tree::prepare(&mut command);
        command
    }

    fn observe(&self) -> Result<usize, &'static str> {
        let output = self.root.path().join("public");
        if !open_regular(&output.join("index.html"))
            .and_then(|file| file.metadata())
            .is_ok_and(|meta| meta.len() > 0)
        {
            return Err("blog_build_no_homepage");
        }
        let manifest = Manifest::read(&output)?;
        Ok(manifest.names().count())
    }

    fn into_output(self, files: usize, diagnostics: String) -> Output {
        let Self {
            _directory_handles: handles,
            root,
        } = self;
        drop(handles);
        // The verified process has already exited. Retain only the successful static output.
        for name in ["source", "runtime"] {
            let _ = fs::remove_dir_all(root.path().join(name));
        }
        Output {
            directory: root,
            files,
            diagnostics,
        }
    }
}

fn write_new(target: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|_| DISK)?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| DISK)
}

pub(super) async fn run(
    storage: PathBuf,
    site: PathBuf,
    engine: PathBuf,
    inputs: Inputs,
    draft: Option<crate::blog_workspace::site_preview::Draft>,
    cancel: CancellationToken,
) -> Result<Output, (&'static str, String)> {
    let stage_cancel = cancel.clone();
    let workspace = tokio::task::spawn_blocking(move || {
        Workspace::stage(
            &storage,
            &site,
            &engine,
            &inputs,
            draft.as_ref(),
            &stage_cancel,
        )
    })
    .await
    .map_err(|_| (DISK, String::new()))?
    .map_err(|code| (code, String::new()))?;
    let mut child = Command::from(workspace.command())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ("blog_build_start_failed", String::new()))?;
    let tree = process_tree::ProcessTree::attach(&child)
        .map_err(|_| ("blog_build_start_failed", String::new()))?;
    let stdout = tokio::spawn(read_output(child.stdout.take().expect("stdout configured")));
    let stderr = tokio::spawn(read_output(child.stderr.take().expect("stderr configured")));
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(CANCELLED),
        result = tokio::time::timeout(TIME_LIMIT, child.wait()) => match result {
            Ok(Ok(status)) if status.success() => Ok(()),
            Ok(_) => Err("blog_build_failed"),
            Err(_) => Err("blog_build_timeout"),
        },
    };
    drop(tree);
    let _ = child.wait().await;
    let diagnostics = format!(
        "{}\n{}",
        stdout.await.unwrap_or_default(),
        stderr.await.unwrap_or_default()
    )
    .trim()
    .to_owned();
    if let Err(error) = result {
        return Err((error, diagnostics));
    }
    if cancel.is_cancelled() {
        return Err((CANCELLED, diagnostics));
    }
    match workspace.observe() {
        Ok(files) => Ok(workspace.into_output(files, diagnostics)),
        Err(error) => Err((error, diagnostics)),
    }
}

async fn read_output(mut stream: impl AsyncRead + Unpin) -> String {
    let mut buffer = [0; 4096];
    let mut log = Vec::new();
    let mut truncated = false;
    while let Ok(count) = stream.read(&mut buffer).await {
        if count == 0 {
            break;
        }
        let remaining = OUTPUT_LIMIT - log.len();
        log.extend(&buffer[..count.min(remaining)]);
        truncated |= count > remaining;
    }
    let mut text = String::from_utf8_lossy(&log).into_owned();
    if truncated {
        text.push_str("\n[output truncated]");
    }
    text
}
