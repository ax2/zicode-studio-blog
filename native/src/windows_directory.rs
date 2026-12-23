use std::{
    fs::{self, File, OpenOptions},
    io,
    mem::{offset_of, size_of},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_RENAME_INFO, FILE_SHARE_READ, FILE_SHARE_WRITE,
    FileIdInfo, FileRenameInfoEx, GetFileInformationByHandleEx, MoveFileW,
    SetFileInformationByHandle,
};

/// Keep a directory and its ancestors from being renamed until the handles are dropped.
pub(crate) fn hold(path: &Path) -> io::Result<(PathBuf, Vec<File>)> {
    let path = fs::canonicalize(path)?;
    let handles = hold_exact(&path)?;
    Ok((path, handles))
}

/// Pin a previously authorized canonical path without following a replacement link.
pub(crate) fn hold_exact(path: &Path) -> io::Result<Vec<File>> {
    let ancestors: Vec<_> = path.ancestors().collect();
    let mut handles = Vec::new();
    for ancestor in ancestors.into_iter().rev() {
        handles.push(open(ancestor, false)?);
    }
    Ok(handles)
}

pub(crate) fn open(path: &Path, for_rename: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    if for_rename {
        options.access_mode(FILE_READ_ATTRIBUTES | DELETE);
    }
    let handle = options.open(path)?;
    let metadata = handle.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("backup directory identity changed"));
    }
    Ok(handle)
}

#[derive(PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct DirectoryId {
    serial: u64,
    file: [u8; 16],
    created: u64,
}

pub(crate) fn identity(directory: &File) -> io::Result<DirectoryId> {
    let mut info = FILE_ID_INFO::default();
    // The buffer matches the layout required by FileIdInfo.
    if unsafe {
        GetFileInformationByHandleEx(
            directory.as_raw_handle(),
            FileIdInfo,
            (&raw mut info).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if info.FileId.Identifier == [0; 16] {
        return Err(io::Error::other("directory identity unavailable"));
    }
    Ok(DirectoryId {
        serial: info.VolumeSerialNumber,
        file: info.FileId.Identifier,
        created: directory.metadata()?.creation_time(),
    })
}

pub(crate) fn publish_open(source: &File, destination: &Path) -> io::Result<()> {
    let name: Vec<u16> = destination.as_os_str().encode_wide().collect();
    let name_bytes = name.len() * size_of::<u16>();
    let name_offset = offset_of!(FILE_RENAME_INFO, FileName);
    // The name buffer ends in a UTF-16 NUL; FileNameLength excludes it.
    let size = name_offset + name_bytes + size_of::<u16>();
    let mut buffer = vec![0_u64; size.div_ceil(size_of::<u64>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // FILE_RENAME_INFO is aligned and the zero-filled buffer holds the terminated name.
    // Zero flags prohibit replacing an occupied destination.
    let renamed = unsafe {
        (*info).Anonymous.Flags = 0;
        (*info).FileNameLength = name_bytes as u32;
        let filename = buffer
            .as_mut_ptr()
            .cast::<u8>()
            .add(name_offset)
            .cast::<u16>();
        std::ptr::copy_nonoverlapping(name.as_ptr(), filename, name.len());
        SetFileInformationByHandle(
            source.as_raw_handle(),
            FileRenameInfoEx,
            info.cast(),
            size as u32,
        )
    };
    if renamed == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn publish(source: &Path, destination: &Path) -> io::Result<()> {
    let source: Vec<u16> = source.as_os_str().encode_wide().chain([0]).collect();
    let target: Vec<u16> = destination.as_os_str().encode_wide().chain([0]).collect();
    // MoveFileW fails if another process creates the destination before publication.
    if unsafe { MoveFileW(source.as_ptr(), target.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
