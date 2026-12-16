//! Local backup CLI. The source is classified once as an existing database and
//! then copied by `manual_backup`; its file set is not rechecked during the copy.
use crate::{
    backup::{BackupRuntime, ClassifiedStartupBackupSource, ManualBackupRequest, manual_backup},
    database::{
        DatabasePaths, close_after, inspect_database_file_set, inspect_migration_state, open_main,
        open_normal_pool,
    },
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::SystemMetadataClock,
};
use std::sync::Arc;

async fn run(
    source: String,
    destination: String,
) -> AppResult<CommandResult<crate::backup::BackupFile>> {
    let paths = DatabasePaths::cli_path(source, ErrorCode::BackupSourceInvalid)?;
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
        if close_after(reader, journal_mode.map_err(Into::into)).await? == "wal" {
            Some(open_normal_pool(&paths).await?)
        } else {
            None
        }
    } else {
        None
    };
    let runtime = BackupRuntime::default();
    let result = crate::cli::with_overwrite(destination, async |path, overwrite_token| {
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
    })
    .await;
    if let Some(pool) = pool {
        pool.close().await;
    }
    result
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
