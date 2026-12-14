//! One other process, by its id: is it still there, and end it.
//!
//! `<program> stop` ends the hub that `hub.json` names. It does that with a call of the system,
//! not with a program (`taskkill.exe`, `/bin/kill`). On Windows the process is opened first and
//! the handle is kept: while it is open the system gives the id to no other process, so what is
//! ended is the process that was opened, whatever happened in between.
#![allow(unsafe_code)]

/// A process of this machine that is not a child of this one.
#[derive(Debug)]
pub(crate) struct Process {
    pid: u32,
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// SAFETY: the handle is a plain kernel handle; waiting on it, ending its process and closing
// it are allowed from any thread.
#[cfg(windows)]
unsafe impl Send for Process {}
// SAFETY: as above; no method changes the handle.
#[cfg(windows)]
unsafe impl Sync for Process {}

/// An id that names one process. 0 is nobody on Windows and the caller's own group for `kill`;
/// an id that does not fit a signed number would name a group there too.
fn names_one_process(pid: u32) -> bool {
    pid != 0 && i32::try_from(pid).is_ok() && pid != std::process::id()
}

impl Process {
    /// The id this was opened with.
    pub(crate) fn pid(&self) -> u32 {
        self.pid
    }
}

#[cfg(windows)]
impl Process {
    /// Open the process `pid` to watch and to end it.
    ///
    /// # Errors
    ///
    /// The id names no process (none, or this one), or the system refuses (a process of
    /// another user).
    pub(crate) fn open(pid: u32) -> Result<Self, String> {
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
        };
        if !names_one_process(pid) {
            return Err(format!("{pid} is not the id of another process"));
        }
        // SAFETY: plain values; the handle is not inheritable and is checked.
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return Err(format!(
                "the process {pid} cannot be opened: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Self { pid, handle })
    }

    /// Whether the process has ended.
    pub(crate) fn is_gone(&self) -> bool {
        use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;
        // SAFETY: the handle is ours and open; a wait of no time only asks.
        unsafe { WaitForSingleObject(self.handle, 0) == WAIT_OBJECT_0 }
    }

    /// End the process now. One that has ended meanwhile is no error.
    ///
    /// # Errors
    ///
    /// The system refused.
    pub(crate) fn end(&self) -> Result<(), String> {
        use windows_sys::Win32::System::Threading::TerminateProcess;
        // SAFETY: the handle is ours and open, with the right to end the process.
        if unsafe { TerminateProcess(self.handle, 1) } != 0 || self.is_gone() {
            Ok(())
        } else {
            Err(format!(
                "the process {} could not be stopped: {}",
                self.pid,
                std::io::Error::last_os_error()
            ))
        }
    }
}

#[cfg(windows)]
impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and closed once.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle) };
    }
}

#[cfg(unix)]
impl Process {
    /// The signal 0 asks whether the process is there and may be signalled; nothing is sent.
    fn signal(&self, signal: libc::c_int) -> std::io::Result<()> {
        // `names_one_process` made sure the id fits and is no group.
        let pid = libc::pid_t::try_from(self.pid).unwrap_or(libc::pid_t::MAX);
        // SAFETY: `kill` with the id of one process and a valid signal number.
        if unsafe { libc::kill(pid, signal) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// Name the process `pid` to watch and to end it.
    ///
    /// # Errors
    ///
    /// The id names no process (none, or this one), or the system refuses (a process of
    /// another user).
    pub(crate) fn open(pid: u32) -> Result<Self, String> {
        if !names_one_process(pid) {
            return Err(format!("{pid} is not the id of another process"));
        }
        let process = Self { pid };
        process
            .signal(0)
            .map_err(|e| format!("the process {pid} cannot be opened: {e}"))?;
        Ok(process)
    }

    /// Whether the process has ended: no process has the id any more, or it has ended and its
    /// parent has not waited for it yet (a zombie: it keeps its id until then, and a signal still
    /// reaches it). That is so for a child of any process, not only of this one: a hub that a
    /// program started and does not wait for (a test, a launcher) stays a zombie after it ended,
    /// and `stop` would wait for it in vain. Nothing is waited for here: the exit status stays for
    /// whoever holds it.
    pub(crate) fn is_gone(&self) -> bool {
        if matches!(self.signal(0), Err(e) if e.raw_os_error() == Some(libc::ESRCH)) {
            return true;
        }
        if is_zombie(self.pid) {
            return true;
        }
        // A system where the state of another process is not read: at least a child of this one
        // that has ended is seen.
        // SAFETY: an all-zero `siginfo_t` is a valid value to be filled in; `waitid` with
        // `WNOHANG | WNOWAIT` neither blocks nor takes the exit status away. It fails for a
        // process that is not a child of this one, and leaves the id 0 for one that still runs.
        unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            libc::waitid(
                libc::P_PID,
                libc::id_t::from(self.pid),
                &raw mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            ) == 0
                && info.si_pid() != 0
        }
    }

    /// Ask the process to end (`SIGTERM`). One that has ended meanwhile is no error.
    ///
    /// # Errors
    ///
    /// The system refused.
    pub(crate) fn end(&self) -> Result<(), String> {
        match self.signal(libc::SIGTERM) {
            Ok(()) => Ok(()),
            Err(e) if e.raw_os_error() == Some(libc::ESRCH) => Ok(()),
            Err(e) => Err(format!(
                "the process {} could not be stopped: {e}",
                self.pid
            )),
        }
    }
}

/// Has the process `pid` ended, with its parent not having waited for it yet (`SZOMB`)? Asked of
/// the system as `ps` asks it: `sysctl` `kern.proc.pid.<pid>`, a `struct kinfo_proc`. Not
/// `proc_pidinfo`: it answers `ESRCH` for the zombie of a hub that `stop` ended (macOS run
/// 49213068085 of tasks-desktop), while `ps` shows it as `Z`.
///
/// The `libc` crate does not describe `kinfo_proc` for macOS; the two fields needed are read at
/// their places in its first member, `struct extern_proc` (`<sys/proc.h>`, the same on every 64-bit
/// macOS): `char p_stat` at 36 and `pid_t p_pid` at 40. The state is believed only when the id at
/// its place is the one asked for: a layout that ever differs answers "no zombie", as before.
#[cfg(target_os = "macos")]
fn is_zombie(pid: u32) -> bool {
    const P_STAT: usize = 36;
    const P_PID: usize = 40;
    let Ok(pid) = libc::c_int::try_from(pid) else {
        return false;
    };
    let mut mib = [libc::CTL_KERN, libc::KERN_PROC, libc::KERN_PROC_PID, pid];
    // 648 bytes, `sizeof(struct kinfo_proc)` on 64-bit macOS; `u64` for its alignment.
    let mut buffer = [0_u64; 81];
    let mut len: libc::size_t = std::mem::size_of_val(&buffer);
    // SAFETY: `mib` names four numbers; the buffer is `len` bytes long and the system writes no
    // further than `len`, which it sets to what it wrote; nothing is set (`newp` is null).
    let asked = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            4,
            buffer.as_mut_ptr().cast(),
            &raw mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    let bytes: Vec<u8> = buffer.iter().flat_map(|word| word.to_ne_bytes()).collect();
    asked == 0
        && len >= P_PID + 4
        && bytes[P_PID..P_PID + 4] == pid.to_ne_bytes()
        && u32::from(bytes[P_STAT]) == libc::SZOMB
}

/// Has the process `pid` ended, with its parent not having waited for it yet? Its state in
/// `/proc/<pid>/stat` (the letter after the name, which is in parentheses and may hold any
/// character) is `Z` (or `X` while it is taken away).
#[cfg(any(target_os = "linux", target_os = "android"))]
fn is_zombie(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            stat.rsplit_once(')')
                .map(|(_, rest)| rest.trim_start().starts_with(['Z', 'X']))
        })
        .unwrap_or(false)
}

/// Other Unix systems: not read, see [`Process::is_gone`].
#[cfg(all(
    unix,
    not(any(target_os = "macos", target_os = "linux", target_os = "android"))
))]
fn is_zombie(_pid: u32) -> bool {
    false
}

#[cfg(not(any(windows, unix)))]
impl Process {
    pub(crate) fn open(pid: u32) -> Result<Self, String> {
        let _ = names_one_process(pid);
        Err("ending a process is not built for this system".to_owned())
    }

    pub(crate) fn is_gone(&self) -> bool {
        false
    }

    pub(crate) fn end(&self) -> Result<(), String> {
        Err("ending a process is not built for this system".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nobody_a_group_and_this_process_are_not_opened() {
        for pid in [0, u32::MAX, u32::MAX - 1, std::process::id()] {
            let err = Process::open(pid).unwrap_err();
            assert!(err.contains("not the id of another process"), "{err}");
        }
    }

    #[test]
    fn an_id_nobody_has_cannot_be_opened() {
        // Ids are multiples of four on Windows and stay far below this on Unix.
        let err = Process::open(0x7fff_fff1).unwrap_err();
        assert!(err.contains("cannot be opened"), "{err}");
    }

    /// A process that has ended and that its parent does not wait for, the parent not being this
    /// process: `sh` starts a short `sleep` in the background and becomes a long one (`exec`),
    /// which never waits for it. The child outlives the `exec`: one that ends before it may be
    /// reaped by the shell (macOS run 49230844629 of appkit: `true` was gone, "cannot be opened").
    /// So it is with a hub that a test started and that `<program> stop` of another
    /// process ends (macOS run of tasks-desktop: "the process could not be stopped").
    ///
    /// On macOS this zombie is seen by `proc_pidinfo` too, so the test does not tell that way from
    /// the `sysctl` one; the zombie of a hub, for which `proc_pidinfo` answers `ESRCH` (why is not
    /// known: a process with threads and children of its own), is held by the two install tests of
    /// tasks-desktop on macOS (`crates/tasks-hub/tests/cli.rs`, no longer skipped in `macos.yml`).
    #[cfg(unix)]
    #[test]
    fn a_process_that_ended_and_that_nobody_waits_for_is_gone() {
        use std::io::BufRead as _;
        let mut parent = std::process::Command::new("sh")
            .args(["-c", "sleep 1 & echo $!; exec sleep 30"])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        std::io::BufReader::new(parent.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let pid: u32 = line.trim().parse().unwrap();
        // Still running (or a zombie, which still takes a signal): it can be opened.
        let process = Process::open(pid).unwrap();
        // One second for the child, then the five the test gave the zombie before.
        let end = std::time::Instant::now() + std::time::Duration::from_secs(6);
        while !process.is_gone() && std::time::Instant::now() < end {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let gone = process.is_gone();
        let _ = parent.kill();
        let _ = parent.wait();
        assert!(gone, "the ended process {pid} is not seen as gone");
    }
}
