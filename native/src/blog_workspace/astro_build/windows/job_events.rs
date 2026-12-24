use std::{
    cell::Cell,
    io,
    mem::size_of_val,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    System::{
        JobObjects::{
            JobObjectAssociateCompletionPortInformation, SetInformationJobObject,
            JOBOBJECT_ASSOCIATE_COMPLETION_PORT,
        },
        SystemServices::JOB_OBJECT_MSG_JOB_MEMORY_LIMIT,
        IO::{CreateIoCompletionPort, GetQueuedCompletionStatus},
    },
};

/// Optional telemetry only: failure to set this up never changes the Job limits.
pub(super) struct JobEvents {
    port: OwnedHandle,
    memory_limit: Cell<bool>,
}
impl JobEvents {
    pub(super) fn attach(job: HANDLE) -> io::Result<Self> {
        let raw = unsafe { CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let port = unsafe { OwnedHandle::from_raw_handle(raw) };
        let association = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
            CompletionKey: null_mut(),
            CompletionPort: port.as_raw_handle(),
        };
        if unsafe {
            SetInformationJobObject(
                job,
                JobObjectAssociateCompletionPortInformation,
                (&association as *const JOBOBJECT_ASSOCIATE_COMPLETION_PORT).cast(),
                size_of_val(&association) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            port,
            memory_limit: Cell::new(false),
        })
    }
    /// Consume a bounded number each pass to keep cancellation responsive.
    pub(super) fn poll(&self) {
        for _ in 0..256 {
            let mut message = 0;
            let mut key = 0;
            let mut value = null_mut();
            let ok = unsafe {
                GetQueuedCompletionStatus(
                    self.port.as_raw_handle(),
                    &mut message,
                    &mut key,
                    &mut value,
                    0,
                )
            };
            if ok == 0 {
                break;
            }
            if message == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT {
                self.memory_limit.set(true);
            }
        }
    }
    pub(super) fn observed_memory_limit(&self) -> bool {
        self.memory_limit.get()
    }
}

#[cfg(test)]
mod tests {
    use super::JobEvents;
    use std::{
        mem::size_of_val,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{Command, Stdio},
        ptr::null,
        thread::sleep,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_JOB_MEMORY,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    fn run(script: &str) -> (i32, bool) {
        let raw = unsafe { CreateJobObjectW(null(), null()) };
        assert!(!raw.is_null());
        let job = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        limits.JobMemoryLimit = 256 * 1024 * 1024;
        assert_ne!(
            unsafe {
                SetInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of_val(&limits) as u32,
                )
            },
            0
        );
        let events = JobEvents::attach(job.as_raw_handle()).unwrap();
        let command = format!("Start-Sleep -Milliseconds 1200; {script}");
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &command])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        assert_ne!(
            unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) },
            0
        );
        let deadline = Instant::now() + Duration::from_secs(20);
        let status = loop {
            events.poll();
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("test process timed out")
            }
            sleep(Duration::from_millis(25));
        };
        sleep(Duration::from_millis(150));
        events.poll();
        (status.code().unwrap_or(-1), events.observed_memory_limit())
    }
    #[test]
    fn success_does_not_report_limit() {
        assert_eq!(
            run("$x = New-Object byte[] 8388608; $x[0]=1; exit 0"),
            (0, false)
        );
    }
    #[test]
    fn ordinary_error_does_not_report_limit() {
        assert_eq!(run("exit 19"), (19, false));
    }
    #[test]
    #[ignore = "Windows Job limit messages are not guaranteed; run explicitly as platform evidence"]
    fn rejected_allocation_reports_limit() {
        assert_eq!(
            run("try { $x = New-Object byte[] 419430400; exit 0 } catch { exit 23 }"),
            (23, true)
        );
    }
    #[test]
    fn cancellation_stops_the_owned_job() {
        use super::super::{inherit, Child, CANCELLED};
        use tokio_util::sync::CancellationToken;
        let raw = unsafe { CreateJobObjectW(null(), null()) };
        assert!(!raw.is_null());
        let job = unsafe { OwnedHandle::from_raw_handle(raw) };
        let events = JobEvents::attach(job.as_raw_handle()).unwrap();
        let mut process = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 15",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        assert_ne!(
            unsafe { AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) },
            0
        );
        let child = Child {
            process: inherit(process.as_raw_handle()).unwrap(),
            job,
            assigned: true,
            events: Some(events),
        };
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert_eq!(child.wait(&cancel), Err(CANCELLED));
        child.drain().unwrap();
        assert!(process.wait().is_ok());
    }
}
