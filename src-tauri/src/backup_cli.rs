//! Local backup CLI, using the same trusted-source orchestration as the UI.
use crate::{
    backup::{BackupRuntime, ClassifiedStartupBackupSource, ManualBackupRequest, manual_backup},
    database::{
        DatabasePaths, inspect_database_file_set, inspect_migration_state, open_main,
        open_normal_pool,
    },
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::SystemMetadataClock,
};
use sqlx::Connection;
use std::{path::PathBuf, sync::Arc};

async fn run(source: String, destination: String) -> AppResult<()> {
    let main = PathBuf::from(source);
    if !main.is_absolute() {
        return Err(AppError::new(
            ErrorCode::BackupSourceInvalid,
            "Supply the absolute path to an existing application database.",
        ));
    }
    let paths = DatabasePaths {
        directory: main
            .parent()
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::BackupSourceInvalid,
                    "The source needs an existing parent folder.",
                )
            })?
            .to_owned(),
        main,
    };
    let file_set = inspect_database_file_set(&paths)?;
    let clock = Arc::new(SystemMetadataClock);
    let classified =
        ClassifiedStartupBackupSource::from_classified(&paths, &file_set, clock.clone())?;
    // History is optional. A current-schema rollback-journal database is also
    // a valid preservation source; backup must not require a WAL transition.
    let pool = if inspect_migration_state(&paths).await?.current {
        let mut reader = open_main(&paths, true).await?;
        let journal_mode = sqlx::query_scalar::<_, String>("PRAGMA journal_mode")
            .fetch_one(&mut reader)
            .await;
        reader.close().await?;
        if journal_mode? == "wal" {
            Some(open_normal_pool(&paths).await?)
        } else {
            None
        }
    } else {
        None
    };
    let runtime = BackupRuntime::default();
    let result = crate::cli::with_overwrite(
        destination,
        async |path, overwrite_token| {
            manual_backup(
                classified.path.clone(),
                pool.as_ref(),
                clock.clone(),
                &runtime,
                ManualBackupRequest {
                    destination_path: Some(path),
                    overwrite_token,
                },
            )
            .await
        },
        || {
            AppError::new(
                ErrorCode::InvalidDestination,
                "The confirmation could not be formatted.",
            )
        },
    )
    .await;
    if let Some(pool) = pool {
        pool.close().await;
    }
    let result = result?;
    let failed = matches!(
        result,
        CommandResult::Failure { .. }
            | CommandResult::Blocked { .. }
            | CommandResult::ValidationError { .. }
    );
    println!(
        "{}",
        serde_json::to_string(&result).map_err(|_| AppError::new(
            ErrorCode::FileWriteFailed,
            "The backup result could not be formatted. Inspect the destination before retrying."
        ))?
    );
    if failed {
        std::process::exit(1);
    }
    Ok(())
}
pub fn execute(mut args: impl Iterator<Item = String>) {
    let result = match args.next().zip(args.next()) {
        Some((source, destination)) if args.next().is_none() => {
            tauri::async_runtime::block_on(run(source, destination))
        }
        _ => Err(AppError::new(
            ErrorCode::InvalidDestination,
            "Usage: ShiftHappens --backup-database ABSOLUTE_DATABASE_PATH ABSOLUTE_DESTINATION_PATH. Existing destinations require interactive confirmation.",
        )),
    };
    crate::cli::finish_file_command(result);
}
