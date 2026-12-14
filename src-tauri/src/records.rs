//! Shared inputs, filters and transactions for editable source records.
use crate::error::{AppError, AppResult, CommandResult, ErrorCode, mutation_result};
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite, SqlitePool, Transaction};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum ActiveStatus {
    Active,
    Inactive,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevisionRequest {
    pub id: String,
    pub expected_revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdRequest {
    pub id: String,
}
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordFilter {
    #[default]
    Current,
    Active,
    Inactive,
    Archived,
    All,
}

pub fn require_not_archived(archived_at: &Option<String>) -> AppResult<()> {
    if archived_at.is_some() {
        return Err(AppError::new(
            ErrorCode::RecordArchived,
            "Archived records are read-only.",
        ));
    }
    Ok(())
}

fn record_filter_values(filter: RecordFilter) -> (Option<bool>, Option<ActiveStatus>) {
    match filter {
        RecordFilter::Current => (Some(false), None),
        RecordFilter::Active => (Some(false), Some(ActiveStatus::Active)),
        RecordFilter::Inactive => (Some(false), Some(ActiveStatus::Inactive)),
        RecordFilter::Archived => (Some(true), None),
        RecordFilter::All => (None, None),
    }
}

// Keep the indexed columns bare so SQLite can seek by archive and active status.
pub(crate) fn push_record_filter(query: &mut QueryBuilder<Sqlite>, filter: RecordFilter) {
    let (archive, active) = record_filter_values(filter);
    if let Some(archived) = archive {
        query.push(if archived {
            " AND archived_at IS NOT NULL"
        } else {
            " AND archived_at IS NULL"
        });
    }
    if let Some(status) = active {
        query.push(" AND active_status=").push_bind(status);
    }
}

pub(crate) enum Change<T> {
    Saved(T),
    Unchanged(T),
}

/// Normalize before taking the write lock. Each service checks revisions and
/// dependencies under that lock, including any checks needed for a no-op.
/// SQLx rolls back on error or cancellation. Report success only after commit.
pub(crate) async fn mutate_record<I, T>(
    pool: &SqlitePool,
    input: AppResult<I>,
    apply: impl AsyncFnOnce(&mut Transaction<'_, Sqlite>, I) -> AppResult<Change<T>>,
) -> CommandResult<T> {
    let result = async {
        let input = input?;
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        match apply(&mut tx, input).await? {
            Change::Saved(data) => {
                tx.commit().await?;
                Ok((data, true))
            }
            Change::Unchanged(data) => {
                tx.rollback().await?;
                Ok((data, false))
            }
        }
    }
    .await;
    mutation_result(result)
}
