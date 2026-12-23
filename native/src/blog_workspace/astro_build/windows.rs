//! A fixed Windows launcher for the reviewed Astro snapshot. No inherited environment.
#[path = "windows/job_events.rs"]
mod job_events;
#[path = "windows/log.rs"]
mod log;

use super::MANAGED_CONFIG_NAME;
use job_events::JobEvents;
use log::read_log;
use std::{
    ffi::OsStr,
    fs::File,
    io,
    mem::{size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile,
};
use windows_sys::Win32::{
    Foundation::{
        DuplicateHandle, LocalFree, DUPLICATE_SAME_ACCESS, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    },
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SetNamedSecurityInfoW, SE_FILE_OBJECT,
        },
        EqualSid, FreeSid, GetSecurityDescriptorDacl, GetSecurityDescriptorSacl,
        GetTokenInformation, TokenAppContainerSid, TokenCapabilities, TokenIsAppContainer,
        TokenUser, DACL_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSID, SECURITY_CAPABILITIES,
        TOKEN_APPCONTAINER_INFORMATION, TOKEN_INFORMATION_CLASS, TOKEN_QUERY, TOKEN_USER,
    },
    System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
            JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
            QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        SystemInformation::GetWindowsDirectoryW,
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
            InitializeProcThreadAttributeList, OpenProcessToken, ResumeThread, TerminateProcess,
            UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
            CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTF_USESTDHANDLES, STARTUPINFOEXW,
        },
    },
};

const TIME_LIMIT: Duration = Duration::from_secs(120);
const START: &str = "blog_build_start_failed";
const FAILED: &str = "blog_build_failed";
const CANCELLED: &str = "blog_build_cancelled";

pub(super) fn run(
    stage: &Path,
    bun: &Path,
    cancel: &CancellationToken,
    direct: bool,
) -> Result<String, (&'static str, String)> {
    if cancel.is_cancelled() {
        return Err((CANCELLED, String::new()));
    }
    // Direct builds still use the same reviewed snapshot, pinned executable, clean
    // environment, handle list, Windows Job, timeout and cancellation. They run as
    // the current user. An AppContainer failure never triggers a direct retry.
    let mut profile = if direct {
        None
    } else {
        Some(Profile::new().map_err(start_error("CreateAppContainerProfile"))?)
    };
    let source = stage.join("source");
    let temp = stage.join("temp");
    let runtime = bun.parent().ok_or((START, String::new()))?;
    if let Some(profile) = &profile {
        profile
            .restrict(stage, runtime, &source, &temp)
            .map_err(start_error(
                "apply Astro AppContainer directory permissions",
            ))?;
    }
    if cancel.is_cancelled() {
        return Err((CANCELLED, String::new()));
    }
    let log_input = File::open("NUL").map_err(start_error("open Astro standard input"))?;
    let (reader, writer) = io::pipe().map_err(start_error("create Astro output pipe"))?;
    let child = Child::launch(
        profile.as_ref(),
        bun,
        &source,
        &temp,
        &log_input,
        writer.as_raw_handle(),
    )
    .map_err(start_error("start the Astro process"))?;
    drop(writer);
    let log = std::thread::Builder::new()
        .name("studio-astro-log".to_owned())
        .spawn(move || read_log(reader))
        .map_err(start_error("start the Astro log reader"))?;
    let result = child.wait(cancel);
    // Descendants must be stopped before reading the log or examining the generated files.
    if let Err(error) = child.drain() {
        return Err(start_error("stop the Astro process job")(error));
    }
    child.poll_events();
    let memory_limit = child.memory_limit_observed();
    drop(child);
    let mut diagnostics = log.join().unwrap_or_default();
    if memory_limit && !matches!(result, Ok(0)) {
        diagnostics.push_str(
            "\nWindows Job reported a job memory limit event; an allocation was rejected.\n",
        );
    }
    if let Some(Err(error)) = profile.as_mut().map(Profile::remove) {
        return Err((
            START,
            format!(
                "{}\n{diagnostics}",
                native_diagnostic("DeleteAppContainerProfile", &error)
            ),
        ));
    }
    match result {
        Ok(0) if !cancel.is_cancelled() => Ok(diagnostics),
        Ok(_) if cancel.is_cancelled() => Err((CANCELLED, diagnostics)),
        Ok(code) => Err((
            FAILED,
            format!("Astro process exited (0x{code:08X}).\n{diagnostics}"),
        )),
        Err(code) => Err((code, diagnostics)),
    }
}

fn start_error(stage: &'static str) -> impl FnOnce(io::Error) -> (&'static str, String) {
    move |error| (START, native_diagnostic(stage, &error))
}

fn native_diagnostic(stage: &str, error: &io::Error) -> String {
    match error.raw_os_error() {
        Some(code) => format!("{stage} failed (0x{:08X}): {error}", code as u32),
        None => format!("{stage} failed: {error}"),
    }
}

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

fn success(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn handle(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() {
        Err(io::Error::last_os_error())
    } else {
        // Every caller supplies a newly allocated, non-pseudo handle.
        Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
    }
}

struct Local(*mut core::ffi::c_void);

impl Drop for Local {
    fn drop(&mut self) {
        // Both SDDL conversion routines return LocalAlloc allocations.
        unsafe { LocalFree(self.0) };
    }
}

struct Profile {
    name: Vec<u16>,
    sid: PSID,
    removed: bool,
}

impl Profile {
    fn new() -> io::Result<Self> {
        let uuid = Uuid::new_v4().simple().to_string();
        let name = wide(format!("zstudio-astro-{}", &uuid[..16]));
        let description = wide("ZiCode Studio offline Astro build");
        let mut sid = null_mut();
        // No capability SIDs and no existing application identity are reused.
        let result = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                name.as_ptr(),
                description.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        if result != 0 {
            return Err(io::Error::from_raw_os_error(result));
        }
        Ok(Self {
            name,
            sid,
            removed: false,
        })
    }

    fn remove(&mut self) -> io::Result<()> {
        let result = unsafe { DeleteAppContainerProfile(self.name.as_ptr()) };
        if result != 0 {
            return Err(io::Error::from_raw_os_error(result));
        }
        self.removed = true;
        Ok(())
    }

    fn restrict(&self, stage: &Path, runtime: &Path, source: &Path, temp: &Path) -> io::Result<()> {
        let package = sid_text(self.sid)?;
        let token = process_token(unsafe { GetCurrentProcess() })?;
        let owner = token_data(&token, TokenUser)?;
        let owner = unsafe { &*owner.as_ptr().cast::<TOKEN_USER>() };
        let user = sid_text(owner.User.Sid)?;
        set_directory(stage, &user, &package, false, false)?;
        set_directory(runtime, &user, &package, true, false)?;
        set_directory(&stage.join("assets"), &user, &package, true, false)?;
        // Protect dependencies before the source is given its writable inheritable ACL.
        set_directory(&source.join("node_modules"), &user, &package, true, false)?;
        for writable in [source, temp, &stage.join("public")] {
            set_directory(writable, &user, &package, true, true)?;
        }
        Ok(())
    }

    fn verify_child(&self, process: HANDLE) -> io::Result<()> {
        let token = process_token(process)?;
        let container = token_data(&token, TokenIsAppContainer)?;
        let sid = token_data(&token, TokenAppContainerSid)?;
        let sid = unsafe { &*sid.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>() };
        let capabilities = token_data(&token, TokenCapabilities)?;
        if container[0] == 0
            || sid.TokenAppContainer.is_null()
            || unsafe { EqualSid(sid.TokenAppContainer, self.sid) } == 0
            || (capabilities[0] as u32) != 0
        {
            return Err(io::Error::other(
                "Astro child did not receive the dedicated no-capability token",
            ));
        }
        Ok(())
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        // First close the whole task process tree, then remove only this unique profile.
        if !self.removed {
            let _ = self.remove();
        }
        unsafe { FreeSid(self.sid) };
    }
}

fn sid_text(sid: PSID) -> io::Result<String> {
    let mut text = null_mut();
    success(unsafe { ConvertSidToStringSidW(sid, &mut text) })?;
    let allocation = Local(text.cast());
    let length = (0..)
        .take_while(|offset| unsafe { *text.add(*offset) } != 0)
        .count();
    let result = String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) })
        .map_err(io::Error::other);
    drop(allocation);
    result
}

fn process_token(process: HANDLE) -> io::Result<OwnedHandle> {
    let mut raw = null_mut();
    success(unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut raw) })?;
    handle(raw)
}

fn token_data(token: &OwnedHandle, class: TOKEN_INFORMATION_CLASS) -> io::Result<Vec<usize>> {
    let mut size = 0;
    // Windows reports the required buffer size on the first call.
    unsafe { GetTokenInformation(token.as_raw_handle(), class, null_mut(), 0, &mut size) };
    if size == 0 || size > 64 * 1024 {
        return Err(io::Error::last_os_error());
    }
    let mut words = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
    success(unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
            words.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    })?;
    Ok(words)
}

fn set_directory(
    path: &Path,
    user: &str,
    package: &str,
    descend: bool,
    writable: bool,
) -> io::Result<()> {
    let rights = if writable { "0x1301bf" } else { "FRFX" };
    let inheritance = if descend { "OICI" } else { "" };
    let label = if writable { "S:(ML;OICI;NW;;;LW)" } else { "" };
    let text = wide(format!(
        "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{user})(A;{inheritance};{rights};;;{package}){label}"
    ));
    let mut descriptor = null_mut();
    success(unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text.as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        )
    })?;
    let descriptor = Local(descriptor);
    let mut dacl = null_mut();
    let mut sacl = null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    success(unsafe {
        GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut dacl, &mut defaulted)
    })?;
    if present == 0 || dacl.is_null() {
        return Err(io::Error::other("missing dedicated Astro build DACL"));
    }
    let mut flags = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
    if writable {
        success(unsafe {
            GetSecurityDescriptorSacl(descriptor.0, &mut present, &mut sacl, &mut defaulted)
        })?;
        if present == 0 || sacl.is_null() {
            return Err(io::Error::other(
                "missing dedicated Astro build integrity label",
            ));
        }
        flags |= LABEL_SECURITY_INFORMATION;
    }
    let path = wide(path.as_os_str());
    let error = unsafe {
        SetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            flags,
            null_mut(),
            null_mut(),
            dacl,
            sacl,
        )
    };
    if error == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(error as i32))
    }
}

struct Attributes {
    pointer: LPPROC_THREAD_ATTRIBUTE_LIST,
    _memory: Vec<usize>,
}

impl Attributes {
    fn new() -> io::Result<Self> {
        let mut size = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut memory = vec![0usize; size.div_ceil(size_of::<usize>())];
        let pointer = memory.as_mut_ptr().cast();
        success(unsafe { InitializeProcThreadAttributeList(pointer, 2, 0, &mut size) })?;
        Ok(Self {
            pointer,
            _memory: memory,
        })
    }

    fn add<T>(&self, attribute: u32, value: &T) -> io::Result<()> {
        success(unsafe {
            UpdateProcThreadAttribute(
                self.pointer,
                0,
                attribute as usize,
                (value as *const T).cast(),
                size_of_val(value),
                null_mut(),
                null(),
            )
        })
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.pointer) };
    }
}

fn inherit(raw: HANDLE) -> io::Result<OwnedHandle> {
    let process = unsafe { GetCurrentProcess() };
    let mut duplicate = null_mut();
    success(unsafe {
        DuplicateHandle(
            process,
            raw,
            process,
            &mut duplicate,
            0,
            1,
            DUPLICATE_SAME_ACCESS,
        )
    })?;
    handle(duplicate)
}

struct Child {
    job: OwnedHandle,
    process: OwnedHandle,
    assigned: bool,
    events: Option<JobEvents>,
}

impl Child {
    fn launch(
        profile: Option<&Profile>,
        bun: &Path,
        source: &Path,
        temp: &Path,
        input: &File,
        output: HANDLE,
    ) -> io::Result<Self> {
        let job = handle(unsafe { CreateJobObjectW(null(), null()) })?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_JOB_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = 32;
        limits.JobMemoryLimit = 1024 * 1024 * 1024;
        success(unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as u32,
            )
        })?;
        // Telemetry must not change whether the isolated build can start.
        let events = JobEvents::attach(job.as_raw_handle()).ok();
        let stdin = inherit(input.as_raw_handle())?;
        let stdout = inherit(output)?;
        let handles = [stdin.as_raw_handle(), stdout.as_raw_handle()];
        let security = profile.map(|profile| SECURITY_CAPABILITIES {
            AppContainerSid: profile.sid,
            ..Default::default()
        });
        let attributes = Attributes::new()?;
        attributes.add(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles)?;
        if let Some(security) = &security {
            attributes.add(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, security)?;
        }
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = stdin.as_raw_handle();
        startup.StartupInfo.hStdOutput = stdout.as_raw_handle();
        startup.StartupInfo.hStdError = stdout.as_raw_handle();
        startup.lpAttributeList = attributes.pointer;
        let mut info = PROCESS_INFORMATION::default();
        let image = wide(bun.as_os_str());
        let args = command_line(bun, source);
        let mut args = wide(&args);
        let env = environment(
            temp,
            source,
            bun.parent()
                .ok_or_else(|| io::Error::other("invalid Astro runtime path"))?,
        )?;
        let cwd = wide(source.as_os_str());
        success(unsafe {
            CreateProcessW(
                image.as_ptr(),
                args.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_NO_WINDOW
                    | CREATE_SUSPENDED
                    | CREATE_UNICODE_ENVIRONMENT
                    | EXTENDED_STARTUPINFO_PRESENT,
                env.as_ptr().cast(),
                cwd.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        })?;
        let process = handle(info.hProcess)?;
        let mut child = Self {
            job,
            process,
            assigned: false,
            events,
        };
        let thread = handle(info.hThread)?;
        let job = child.job.as_raw_handle();
        let process = child.process.as_raw_handle();
        success(unsafe { AssignProcessToJobObject(job, process) })?;
        child.assigned = true;
        let mut in_job = 0;
        success(unsafe { IsProcessInJob(process, job, &mut in_job) })?;
        if in_job == 0 {
            return Err(io::Error::other(
                "dedicated Astro process job was not installed",
            ));
        }
        if let Some(profile) = profile {
            profile.verify_child(process)?;
        }
        if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok(child)
    }

    fn wait(&self, cancel: &CancellationToken) -> Result<u32, &'static str> {
        let deadline = Instant::now() + TIME_LIMIT;
        while !cancel.is_cancelled() {
            self.poll_events();
            match unsafe { WaitForSingleObject(self.process.as_raw_handle(), 50) } {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    success(unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) })
                        .map_err(|_| FAILED)?;
                    return Ok(code);
                }
                WAIT_TIMEOUT if Instant::now() < deadline => {}
                WAIT_TIMEOUT => return Err("blog_build_timeout"),
                _ => return Err(FAILED),
            }
        }
        Err(CANCELLED)
    }

    fn poll_events(&self) {
        if let Some(events) = &self.events {
            events.poll();
        }
    }

    fn memory_limit_observed(&self) -> bool {
        self.events
            .as_ref()
            .is_some_and(JobEvents::observed_memory_limit)
    }

    fn drain(&self) -> io::Result<()> {
        let job = self.job.as_raw_handle();
        let _ = unsafe { TerminateJobObject(job, 1) };
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            success(unsafe {
                QueryInformationJobObject(
                    job,
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of_val(&accounting) as u32,
                    null_mut(),
                )
            })?;
            if accounting.ActiveProcesses == 0 {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(io::Error::other("Astro Job failed to exit"));
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        // On setup failure the suspended process may not yet belong to the Job.
        unsafe {
            if self.assigned {
                TerminateJobObject(self.job.as_raw_handle(), 1);
            } else {
                TerminateProcess(self.process.as_raw_handle(), 1);
            }
            WaitForSingleObject(self.process.as_raw_handle(), 3000);
        }
    }
}

fn command_line(bun: &Path, source: &Path) -> String {
    let script = source.join("node_modules/astro/astro.js");
    // Astro resolves --config relative to --root, including on Windows.
    format!(
        "\"{}\" --no-install \"{}\" build --root \"{}\" --config \"{}\"",
        bun.display(),
        script.display(),
        source.display(),
        MANAGED_CONFIG_NAME
    )
}

fn environment(temp: &Path, source: &Path, runtime: &Path) -> io::Result<Vec<u16>> {
    let mut windows = [0u16; 260];
    let length =
        unsafe { GetWindowsDirectoryW(windows.as_mut_ptr(), windows.len() as u32) } as usize;
    if length == 0 || length >= windows.len() {
        return Err(io::Error::last_os_error());
    }
    let windows = String::from_utf16(&windows[..length]).map_err(io::Error::other)?;
    let esbuild = source.join("node_modules/@esbuild/win32-x64/esbuild.exe");
    let mut entries = [
        format!("APPDATA={}", temp.display()),
        "ASTRO_TELEMETRY_DISABLED=1".into(),
        // Astro compiles WASM and JavaScript in the same bounded Windows job.
        "BUN_JSC_useConcurrentJIT=0".into(),
        "CI=1".into(),
        format!("ESBUILD_BINARY_PATH={}", esbuild.display()),
        format!("HOME={}", temp.display()),
        format!("LOCALAPPDATA={}", temp.display()),
        "NODE_ENV=production".into(),
        format!("PATH={}", runtime.display()),
        format!("ProgramData={}", temp.display()),
        format!("SystemRoot={windows}"),
        format!("TEMP={}", temp.display()),
        format!("TMP={}", temp.display()),
        format!("USERPROFILE={}", temp.display()),
        format!("windir={windows}"),
    ];
    entries.sort_unstable_by_key(|entry| entry.to_ascii_lowercase());
    Ok(entries.iter().flat_map(wide).chain(Some(0)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_the_windows_api_and_hresult_for_profile_denial() {
        let error = io::Error::from_raw_os_error(0x80070005_u32 as i32);
        let (code, diagnostic) = start_error("CreateAppContainerProfile")(error);
        assert_eq!(code, "blog_build_start_failed");
        assert!(diagnostic.starts_with("CreateAppContainerProfile failed (0x80070005):"));
    }

    #[test]
    fn executes_only_the_fixed_cli_and_managed_config() {
        let source = Path::new(r"C:\Owned fixture\source");
        let bun = Path::new(r"C:\Owned fixture\runtime\bun.exe");
        assert_eq!(
            command_line(bun, source),
            format!(
                "\"{}\" --no-install \"{}\" build --root \"{}\" --config \"{}\"",
                bun.display(),
                source.join("node_modules/astro/astro.js").display(),
                source.display(),
                ".studio-astro.config.mjs",
            ),
        );
    }
}
