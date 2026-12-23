//! Windows file and directory guards shared by the two isolated builders.
use super::site;
use crate::windows_directory;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

const MAX_ENTRIES: usize = 10_000;
const MAX_OUTPUT_BYTES: u64 = 512 * 1024 * 1024;
const CHANGED: &str = "blog_publish_changed";
const WRITE_FAILED: &str = "blog_publish_write_failed";
#[derive(PartialEq, Eq, Serialize, serde::Deserialize)]
pub(super) struct Manifest {
    files: BTreeMap<String, FileProof>,
    bytes: u64,
}

#[derive(PartialEq, Eq, Serialize, serde::Deserialize)]
struct FileProof(u64, [u8; 32]);

#[derive(Clone, Copy, PartialEq, Eq)]
enum CopyMode {
    Snapshot,
    Publication,
    HistoricalPublication,
}
pub(super) fn is_local_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        return false;
    };
    let drive = format!("{}:\\", char::from(letter));
    let wide: Vec<_> = drive.as_str().encode_utf16().chain([0]).collect();
    // Removable disk, fixed disk and RAM disk. Mapped network folders are outside this sink.
    matches!(unsafe { GetDriveTypeW(wide.as_ptr()) }, 2 | 3 | 6)
}

pub(super) fn pinned(path: &Path) -> io::Result<Vec<File>> {
    let (resolved, handles) = windows_directory::hold(path)?;
    if resolved != path {
        return Err(io::Error::other("directory changed"));
    }
    Ok(handles)
}

fn hold_child_directories(root: &Path, path: &Path, create: bool) -> io::Result<Vec<File>> {
    let mut current = root.to_owned();
    let mut handles = Vec::new();
    let relative = path.strip_prefix(root).map_err(io::Error::other)?;
    for name in relative.components() {
        let Component::Normal(name) = name else {
            return Err(io::Error::other("invalid child directory"));
        };
        current.push(name);
        if create {
            match fs::create_dir(&current) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        handles.push(windows_directory::open(&current, false)?);
    }
    Ok(handles)
}

fn local_path(relative: &str) -> PathBuf {
    relative.split('/').collect()
}

pub(super) fn open_regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || site::linked(&metadata) {
        return Err(io::Error::other("not a regular file"));
    }
    Ok(file)
}

fn measure(mut input: File, mut out: impl Write, maximum: u64) -> io::Result<FileProof> {
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        if bytes > maximum {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "file exceeded approved size",
            ));
        }
        hash.update(&buffer[..count]);
        out.write_all(&buffer[..count])?;
    }
    Ok(FileProof(bytes, hash.finalize().into()))
}

fn single_link(file: &File) -> bool {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) }) != 0
        && info.nNumberOfLinks == 1
}

impl Manifest {
    pub(super) fn empty() -> Self {
        Self {
            files: BTreeMap::new(),
            bytes: 0,
        }
    }

    pub(super) fn append(&mut self, prefix: &str, nested: Self) {
        self.bytes += nested.bytes;
        self.files.extend(
            nested
                .files
                .into_iter()
                .map(|(name, value)| (format!("{prefix}/{name}"), value)),
        );
    }

    pub(super) fn split_public(self) -> (Self, Self) {
        let mut source = Self::empty();
        let mut assets = Self::empty();
        for (path, proof) in self.files {
            if let Some(key) = path.strip_prefix("public/") {
                assets.bytes += proof.0;
                assets.files.insert(key.to_owned(), proof);
            } else {
                source.bytes += proof.0;
                source.files.insert(path, proof);
            }
        }
        (source, assets)
    }

    pub(super) fn names(&self) -> impl Iterator<Item = &String> {
        self.files.keys()
    }

    pub(super) fn digest(&self) -> String {
        let mut hash = Sha256::new();
        for (name, FileProof(bytes, contents)) in &self.files {
            hash.update((name.len() as u64).to_le_bytes());
            hash.update(name.as_bytes());
            hash.update(bytes.to_le_bytes());
            hash.update(contents);
        }
        format!("{:x}", hash.finalize())
    }

    pub(super) fn contains_path(&self, name: &str) -> bool {
        self.files.contains_key(name)
    }

    pub(super) fn add_file(
        &mut self,
        root: &Path,
        name: &str,
        limit: u64,
    ) -> Result<(), &'static str> {
        let _root = pinned(root).map_err(|_| CHANGED)?;
        let file = open_regular(&root.join(name)).map_err(|_| CHANGED)?;
        let proof = measure(file, io::sink(), limit).map_err(|_| CHANGED)?;
        self.bytes += proof.0;
        self.files.insert(name.to_owned(), proof);
        Ok(())
    }

    pub(super) fn check_limits(&self) -> Result<(), &'static str> {
        if self.bytes > MAX_OUTPUT_BYTES || self.files.len() > MAX_ENTRIES {
            return Err("blog_publish_output_limit");
        }
        Ok(())
    }

    pub(super) fn copy_pinned(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.copy(source_root, target_root, checkpoint, CopyMode::Publication)
    }

    /// A build snapshot is disposable and never resumed after a crash.
    pub(super) fn copy_snapshot(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.copy(source_root, target_root, checkpoint, CopyMode::Snapshot)
    }

    fn copy(
        &self,
        source_root: &Path,
        target_root: &Path,
        checkpoint: impl Fn() -> Result<(), &'static str>,
        mode: CopyMode,
    ) -> Result<(), &'static str> {
        let mut pinned_parent: Option<(PathBuf, Vec<File>, Vec<File>)> = None;
        for (id, proof) in &self.files {
            checkpoint()?;
            let relative = local_path(id);
            let parent = relative.parent().ok_or(CHANGED)?;
            if pinned_parent
                .as_ref()
                .is_none_or(|(held, _, _)| held != parent)
            {
                let source_directory = source_root.join(parent);
                let target_directory = target_root.join(parent);
                let source_handles = pinned(&source_directory).map_err(|_| CHANGED)?;
                let target_handles = hold_child_directories(target_root, &target_directory, true)
                    .map_err(|_| WRITE_FAILED)?;
                pinned_parent = Some((parent.to_owned(), source_handles, target_handles));
            }
            let source = open_regular(&source_root.join(&relative)).map_err(|_| CHANGED)?;
            if mode == CopyMode::HistoricalPublication && !single_link(&source) {
                return Err(CHANGED);
            }
            let target = target_root.join(relative);
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map_err(|_| WRITE_FAILED)?;
            let copied = measure(source, &mut output, proof.0).map_err(|_| WRITE_FAILED)?;
            if &copied != proof {
                return Err(CHANGED);
            }
            if mode != CopyMode::Snapshot {
                output.sync_all().map_err(|_| WRITE_FAILED)?;
            }
        }
        Ok(())
    }

    pub(super) fn read(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_publish_output_invalid")?;
        Self::read_pinned(root)
    }

    fn read_pinned(root: &Path) -> Result<Self, &'static str> {
        Self::scan(root, MAX_ENTRIES, false)
    }

    pub(super) fn read_generated(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_publish_output_invalid")?;
        Self::scan(root, MAX_ENTRIES, true)
    }

    pub(super) fn read_dependencies(root: &Path) -> Result<Self, &'static str> {
        let _root = pinned(root).map_err(|_| "blog_build_dependency_unverified")?;
        // The fixed Windows Astro closure alone has more than 10,000 files.
        Self::scan(root, 20_000, false)
    }

    fn scan(root: &Path, max_entries: usize, generated: bool) -> Result<Self, &'static str> {
        const INVALID_OUTPUT: &str = "blog_publish_output_invalid";
        const TOO_LARGE: &str = "blog_publish_output_limit";
        let mut files = BTreeMap::new();
        let mut bytes = 0;
        let mut entries = 0;
        let mut dirs = vec![root.to_owned()];
        while let Some(directory) = dirs.pop() {
            let _held =
                hold_child_directories(root, &directory, false).map_err(|_| INVALID_OUTPUT)?;
            for entry in directory.read_dir().map_err(|_| INVALID_OUTPUT)? {
                entries += 1;
                if entries > max_entries {
                    return Err(TOO_LARGE);
                }
                let entry = entry.map_err(|_| INVALID_OUTPUT)?;
                let path = entry.path();
                let metadata = path.symlink_metadata().map_err(|_| INVALID_OUTPUT)?;
                if site::linked(&metadata) || entry.file_name().eq_ignore_ascii_case(".git") {
                    return Err(INVALID_OUTPUT);
                }
                if metadata.is_dir() {
                    dirs.push(path);
                    continue;
                }
                if metadata.len() > MAX_OUTPUT_BYTES - bytes {
                    return Err(TOO_LARGE);
                }
                let name = path
                    .strip_prefix(root)
                    .ok()
                    .and_then(Path::to_str)
                    .ok_or(INVALID_OUTPUT)?
                    .replace(std::path::MAIN_SEPARATOR, "/");
                if name.chars().any(char::is_control) {
                    return Err(INVALID_OUTPUT);
                }
                let file = open_regular(&path).map_err(|_| INVALID_OUTPUT)?;
                // Generated artifacts must not retain references to an arbitrary file.
                if generated && !single_link(&file) {
                    return Err(INVALID_OUTPUT);
                }
                let proof =
                    measure(file, io::sink(), MAX_OUTPUT_BYTES - bytes).map_err(|error| {
                        if error.kind() == ErrorKind::InvalidData {
                            TOO_LARGE
                        } else {
                            INVALID_OUTPUT
                        }
                    })?;
                bytes += proof.0;
                files.insert(name, proof);
            }
        }
        Ok(Self { files, bytes })
    }
}
