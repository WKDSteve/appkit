//! The pipes of a kept child on Windows. A read or a write of one runs on a thread of the runtime
//! and does not end with its future: dropping the future would leave the thread blocked and the
//! pipe open until the process that holds the other end is gone, and a runtime that is dropped
//! waits for that thread. So a pipe is given up by cancelling what runs on it.

#![allow(unsafe_code)]

use std::os::windows::io::{AsRawHandle, BorrowedHandle, OwnedHandle, RawHandle};
use std::sync::{Mutex, PoisonError};

use windows_sys::Win32::Foundation::ERROR_OPERATION_ABORTED;
use windows_sys::Win32::System::IO::CancelIoEx;

/// Own handles on the three pipes of a call. Own ones: the number of a handle the call has closed
/// may stand for something else by now, and cancelling that would hit a stranger.
#[derive(Debug)]
pub(super) struct Held {
    /// Given back once everything is written: the child sees the end of its input only when no
    /// handle on the writing end is left.
    input: Mutex<Option<OwnedHandle>>,
    output: [OwnedHandle; 2],
}

fn own(pipe: RawHandle) -> Option<OwnedHandle> {
    // SAFETY: the caller owns the pipe while this runs.
    unsafe { BorrowedHandle::borrow_raw(pipe) }
        .try_clone_to_owned()
        .ok()
}

impl Held {
    /// `None` when a handle cannot be had: then the pipes are waited for as they are.
    pub(super) fn of(input: RawHandle, output: [RawHandle; 2]) -> Option<Self> {
        let [a, b] = output.map(own);
        Some(Self {
            input: Mutex::new(Some(own(input)?)),
            output: [a?, b?],
        })
    }

    /// Nothing more is written.
    pub(super) fn input_done(&self) {
        *self.input.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// Cancel every read and write that waits on one of the pipes. One that has not begun yet is
    /// not reached, so the caller asks again until the pipes are done with. A read that has bytes
    /// to give does not wait, so nothing that was written is lost.
    pub(super) fn cancel(&self) {
        let input = self.input.lock().unwrap_or_else(PoisonError::into_inner);
        for pipe in input.iter().chain(&self.output) {
            // SAFETY: the handle is ours and open; a null pointer names every operation on it.
            unsafe { CancelIoEx(pipe.as_raw_handle().cast(), std::ptr::null()) };
        }
    }
}

/// Whether `error` is what a cancelled read or write ends with.
pub(super) fn cancelled(error: &std::io::Error) -> bool {
    error.raw_os_error() == i32::try_from(ERROR_OPERATION_ABORTED).ok()
}
