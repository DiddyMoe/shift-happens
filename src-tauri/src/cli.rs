//! Local command selection and console interaction. The application owns
//! the single-instance and directory locks for the entire operation.
use crate::{
    database,
    error::{AppError, AppResult, CommandResult, ErrorCode},
};
use serde::Serialize;
use std::io::{self, Write};

// Identify the operation early, but only execute it after the instance gates.
pub(crate) fn local_cli() -> Option<fn()> {
    match std::env::args_os().nth(1)?.to_str()? {
        "--export-schedule" => Some(|| crate::export_cli::execute(operands())),
        "--backup-database" => Some(|| crate::backup_cli::execute(operands())),
        "--validate-schedule" => Some(|| crate::validation::execute_cli(operands())),
        "--generation-diagnostic" => Some(|| crate::generation_diagnostic::execute(operands())),
        "--sqlite-engine-info" => Some(print_engine_info),
        _ => None,
    }
}

/// Release builds are GUI programs, which Windows starts without the terminal
/// they were typed into. Attach to it, so results and the overwrite prompt are
/// visible. Attaching gives a missing stream a console handle, but it can also
/// replace a redirected one, as with `>` and `|` in cmd, so those are put back.
#[cfg(windows)]
#[allow(unsafe_code, reason = "Windows console calls with no safe wrapper")]
pub(crate) fn attach_console() {
    use windows_sys::Win32::{
        Storage::FileSystem::{FILE_TYPE_UNKNOWN, GetFileType},
        System::Console::{
            ATTACH_PARENT_PROCESS, AttachConsole, GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
            STD_OUTPUT_HANDLE, SetStdHandle,
        },
    };
    // Checked before attaching, which opens handles that could reuse a stale value.
    let redirected = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE]
        // SAFETY: no pointers.
        .map(|stream| (stream, unsafe { GetStdHandle(stream) }))
        .into_iter()
        // SAFETY: a null or stale handle only makes GetFileType report unknown.
        .filter(|&(_, handle)| unsafe { GetFileType(handle) } != FILE_TYPE_UNKNOWN)
        .collect::<Vec<_>>();
    // SAFETY: no pointers. It fails without effect when there is no terminal.
    if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } == 0 {
        return;
    }
    for (stream, handle) in redirected {
        // SAFETY: a live handle this process inherited and never closes.
        unsafe { SetStdHandle(stream, handle) };
    }
}

// std::env::args panics on a non-Unicode argument. Refuse one instead of
// converting it lossily, which could name a different file.
fn operands() -> std::vec::IntoIter<String> {
    let Ok(operands) = std::env::args_os()
        .skip(2)
        .map(std::ffi::OsString::into_string)
        .collect::<Result<Vec<_>, _>>()
    else {
        let error = AppError::new(
            ErrorCode::InvalidText,
            "Command arguments must be valid Unicode text.",
        );
        if let Ok(output) = serde_json::to_string(&CommandResult::<()>::Failure { error }) {
            let _ = writeln!(io::stderr(), "{output}");
        }
        std::process::exit(1);
    };
    operands.into_iter()
}

fn print_engine_info() {
    let engine = match tauri::async_runtime::block_on(database::loaded_sqlite_engine()) {
        Ok(engine) => engine,
        Err(error) => {
            let _ = writeln!(io::stderr(), "{error}");
            std::process::exit(1);
        }
    };
    let migrations: Vec<_> = database::MIGRATOR
        .iter()
        .map(|m| {
            serde_json::json!({
                "version": m.version,
                "checksum": m.checksum.iter().map(|b| format!("{b:02x}")).collect::<String>()
            })
        })
        .collect();
    let info = serde_json::json!({
        "application_version": env!("CARGO_PKG_VERSION"),
        "engine": engine,
        "sqlx_and_backup_match": true,
        "migrations": migrations,
    });
    print_report(info);
}

// A consumer may close its pipe early. A failed println! would panic
// during Tauri setup and show the desktop startup failure dialog.
fn write_line(output: impl std::fmt::Display) -> io::Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{output}")?;
    out.flush()
}

fn print_report(output: impl std::fmt::Display) {
    if let Err(error) = write_line(output) {
        let _ = writeln!(io::stderr(), "Could not write the command result. {error}");
        std::process::exit(1);
    }
}

/// Only retry the original operation once, with the observed path and token
/// returned by that operation. EOF and any other response cancel the write.
pub(crate) async fn with_overwrite<T: Serialize>(
    destination: String,
    write: impl AsyncFn(String, Option<String>) -> CommandResult<T>,
) -> AppResult<CommandResult<T>> {
    let first = write(destination, None).await;
    let CommandResult::RequiresOverwrite {
        destination_path,
        overwrite_token,
    } = &first
    else {
        return Ok(first);
    };
    write_file_result(
        &first,
        "The confirmation could not be displayed. No file was replaced.",
    )?;
    writeln!(
        io::stderr(),
        "Type REPLACE to replace exactly this observed file. Any other response cancels."
    )
    .map_err(|_| {
        AppError::new(
            ErrorCode::FileWriteFailed,
            "The prompt could not be displayed. No file was replaced.",
        )
    })?;
    let answer = tauri::async_runtime::spawn_blocking(|| {
        let mut answer = String::new();
        io::stdin()
            .read_line(&mut answer)
            .map(|_| answer.trim() == "REPLACE")
    })
    .await;
    if matches!(answer, Ok(Ok(true))) {
        Ok(write(destination_path.clone(), Some(overwrite_token.clone())).await)
    } else {
        Ok(CommandResult::Canceled)
    }
}

fn write_file_result<T: Serialize>(
    result: &CommandResult<T>,
    message: &'static str,
) -> AppResult<()> {
    let failed = || AppError::new(ErrorCode::FileWriteFailed, message);
    let output = serde_json::to_string(result).map_err(|_| failed())?;
    write_line(output).map_err(|_| failed())
}

/// Report only after the database handles have closed. A lost receipt does
/// not imply that publishing the file failed.
pub(crate) fn finish_file_command<T: Serialize>(result: AppResult<CommandResult<T>>) {
    let outcome = result.and_then(|result| {
        write_file_result(
            &result,
            "The file result could not be displayed. Inspect the destination before retrying.",
        )?;
        Ok(matches!(result, CommandResult::Success { .. }))
    });
    match outcome {
        Ok(true) => return,
        Ok(false) => (),
        Err(error) => {
            if let Ok(output) = serde_json::to_string(&CommandResult::<()>::Failure { error }) {
                let _ = writeln!(io::stderr(), "{output}");
            }
        }
    }
    std::process::exit(1);
}

pub(crate) fn print_summary<T: Serialize>(result: AppResult<T>, format_error: &str) {
    let failed = result.is_err();
    match serde_json::to_string(&CommandResult::from(result)) {
        Ok(output) => print_report(output),
        Err(_) => {
            let _ = writeln!(io::stderr(), "{format_error}");
            std::process::exit(1);
        }
    }
    if failed {
        std::process::exit(1);
    }
}
