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
use std::sync::Arc;

async fn run(
    database: String,
    schedule_id: String,
    format: String,
    destination: String,
) -> AppResult<CommandResult<exports::ExportFile>> {
    let paths = DatabasePaths::cli_path(database, ErrorCode::InvalidDestination)?;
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
    crate::cli::with_overwrite(destination, async |path, overwrite_token| {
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
                pages: None,
                expected_digest: None,
            },
            format,
        )
        .await
    })
    .await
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
