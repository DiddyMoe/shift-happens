//! Narrow local export CLI calling the same services as the manager screen.
//! Reports only file metadata/diagnostics; never dumps manager-entered text.
use crate::{
    database::{DatabasePaths, inspect_migration_state},
    error::{AppError, AppResult, CommandResult, ErrorCode},
    export_snapshot::ExportFormat,
    exports::{self, ExportRequest},
    metadata::SystemMetadataClock,
    safe_destination::SafeDestinationService,
};
use std::{path::PathBuf, sync::Arc};

async fn run(
    database: String,
    schedule_id: String,
    format: String,
    destination: String,
) -> AppResult<()> {
    let main = PathBuf::from(database);
    if !main.is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidDestination,
            "Supply an absolute existing application database path.",
        ));
    }
    let paths = DatabasePaths {
        directory: main
            .parent()
            .ok_or_else(crate::export_snapshot::structural)?
            .to_owned(),
        main,
    };
    if !inspect_migration_state(&paths).await?.current {
        return Err(AppError::new(
            ErrorCode::MigrationInvalid,
            "Exports require a current application database. The export CLI never initializes or migrates it.",
        ));
    }
    let compact_manager = format == "pdf-summary";
    let format = match format.as_str() {
        "xlsx" => ExportFormat::Xlsx,
        "pdf" | "pdf-summary" => ExportFormat::Pdf,
        _ => {
            return Err(AppError::new(
                ErrorCode::InvalidDestination,
                "Choose xlsx, pdf or pdf-summary.",
            ));
        }
    };
    let destinations = Arc::new(SafeDestinationService::default());
    let clock = Arc::new(SystemMetadataClock);
    let result = crate::cli::with_overwrite(
        destination,
        async |path, overwrite_token| {
            exports::export(
                &paths,
                clock.clone(),
                destinations.clone(),
                ExportRequest {
                    staff_copy: false,
                    compact_manager,
                    expected_revision: None,
                    schedule_id: schedule_id.clone(),
                    destination_path: Some(path),
                    overwrite_token,
                },
                format,
            )
            .await
        },
        crate::export_xlsx::generation_error,
    )
    .await?;
    let failed = matches!(result, CommandResult::Failure { .. });
    println!(
        "{}",
        serde_json::to_string(&result).map_err(|_| crate::export_xlsx::generation_error())?
    );
    if failed {
        std::process::exit(1);
    }
    Ok(())
}
pub fn execute(mut args: impl Iterator<Item = String>) {
    let arguments = args
        .next()
        .zip(args.next())
        .zip(args.next())
        .zip(args.next());
    let result = match arguments {
        Some((((database, schedule), format), destination)) if args.next().is_none() => {
            tauri::async_runtime::block_on(run(database, schedule, format, destination))
        }
        _ => Err(AppError::new(
            ErrorCode::InvalidDestination,
            "Usage: ShiftHappens --export-schedule ABSOLUTE_DATABASE_PATH SCHEDULE_ID xlsx|pdf|pdf-summary ABSOLUTE_DESTINATION_PATH. Existing files require interactive confirmation.",
        )),
    };
    crate::cli::finish_file_command(result);
}
