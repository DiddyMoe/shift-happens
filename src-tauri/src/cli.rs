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
        "--export-schedule" => Some(|| crate::export_cli::execute(std::env::args().skip(2))),
        "--backup-database" => Some(|| crate::backup_cli::execute(std::env::args().skip(2))),
        "--validate-schedule" => Some(|| crate::validation::execute_cli(std::env::args().skip(2))),
        "--generation-diagnostic" => {
            Some(|| crate::generation_diagnostic::execute(std::env::args().skip(2)))
        }
        "--sqlite-engine-info" => Some(print_engine_info),
        _ => None,
    }
}

fn print_engine_info() {
    let engine = match tauri::async_runtime::block_on(database::loaded_sqlite_engine()) {
        Ok(engine) => engine,
        Err(error) => {
            eprintln!("{error}");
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
    println!("{info}");
}

/// Only retry the original operation once, with the observed path and token
/// returned by that operation. EOF and any other response cancel the write.
pub(crate) async fn with_overwrite<T: Serialize>(
    destination: String,
    write: impl AsyncFn(String, Option<String>) -> CommandResult<T>,
    format_error: fn() -> AppError,
) -> AppResult<CommandResult<T>> {
    let first = write(destination, None).await;
    let CommandResult::RequiresOverwrite {
        destination_path,
        overwrite_token,
    } = &first
    else {
        return Ok(first);
    };
    println!(
        "{}",
        serde_json::to_string(&first).map_err(|_| format_error())?
    );
    io::stdout().flush().map_err(|_| {
        AppError::new(
            ErrorCode::FileWriteFailed,
            "The confirmation could not be displayed.",
        )
    })?;
    eprintln!("Type REPLACE to replace exactly this observed file; any other response cancels.");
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

pub(crate) fn finish_file_command(result: AppResult<()>) {
    if let Err(error) = result {
        if let Ok(output) = serde_json::to_string(&CommandResult::<()>::Failure { error }) {
            eprintln!("{output}");
        }
        std::process::exit(1);
    }
}

pub(crate) fn print_summary<T: Serialize>(result: AppResult<T>, format_error: &str) {
    let failed = result.is_err();
    match serde_json::to_string(&CommandResult::from(result)) {
        Ok(output) => println!("{output}"),
        Err(_) => {
            eprintln!("{format_error}");
            std::process::exit(1);
        }
    }
    if failed {
        std::process::exit(1);
    }
}
