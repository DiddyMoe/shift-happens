use crate::{
    employees::{
        ActiveStatus, IdRequest, RevisionRequest, normalize_optional_notes, read_employee,
    },
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::MetadataClock,
    positions::read_position,
    target_restrictions::{self as store, Target},
    text::normalize_required_text,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};

pub use store::RestrictionType as PositionRestrictionType;
pub type PositionRestriction = store::Restriction<PositionRestrictionData>;
pub type CreatePositionRestrictionRequest = store::CreateRequest<PositionRestrictionData>;
pub type UpdatePositionRestrictionRequest = store::UpdateRequest<PositionRestrictionData>;
pub type ListPositionRestrictionsRequest = store::ListRequest;
pub(crate) use store::verify_restriction;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(deny_unknown_fields)]
pub struct PositionRestrictionData {
    pub shift_position_id: String,
    pub restriction_type: PositionRestrictionType,
    pub active_status: ActiveStatus,
    pub notes: Option<String>,
}
impl Target for PositionRestrictionData {
    store::restriction_sql!("employee_position_restrictions", "shift_position_id");

    const INVALID: &str = "A stored position restriction is invalid.";
    const NONCANONICAL: &str =
        "A stored position restriction requires investigation; it has not been changed.";
    const MISSING: &str = "The position restriction could not be found.";
    const EXISTS: &str = "An active restriction already exists for this employee and position. Edit it or make it inactive first.";
    const STALE: &str = "Reload the position restriction before saving.";
    const MISSING_SOURCE: &str = "The position could not be found.";
    fn normalized(mut self) -> AppResult<Self> {
        // IDs identify a stored row; do not silently trim into a different reference.
        if normalize_required_text(&self.shift_position_id)? != self.shift_position_id {
            return Err(AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose a saved position.",
            ));
        }
        self.notes = normalize_optional_notes(self.notes)?;
        Ok(self)
    }

    fn target_id(&self) -> &str {
        &self.shift_position_id
    }
    fn into_target_id(self) -> String {
        self.shift_position_id
    }
    fn status(&self) -> ActiveStatus {
        self.active_status
    }
    fn deactivate(&mut self) {
        self.active_status = ActiveStatus::Inactive;
    }
    fn restriction_type(&self) -> store::RestrictionType {
        self.restriction_type
    }
    fn notes(&self) -> Option<&str> {
        self.notes.as_deref()
    }
    async fn require_active_sources(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        employee_id: &str,
    ) -> AppResult<()> {
        let employee = read_employee(tx, employee_id).await?;
        let position = read_position(tx, self.target_id()).await?;
        if employee.archived_at.is_some() || employee.data.active_status != ActiveStatus::Active {
            let mut error = AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose an active, non-archived employee before adding or reactivating a position restriction.",
            );
            error.context.id = Some(employee.id);
            return Err(error);
        }
        if position.archived_at.is_some() || position.data.active_status != ActiveStatus::Active {
            let mut error = AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose an active, non-archived position before adding or reactivating a position restriction.",
            );
            error.context.id = Some(position.id);
            return Err(error);
        }
        Ok(())
    }
}

pub async fn get_restriction(
    pool: &SqlitePool,
    request: IdRequest,
) -> AppResult<PositionRestriction> {
    store::get_restriction::<PositionRestrictionData>(pool, request).await
}

pub async fn list_restrictions(
    pool: &SqlitePool,
    request: ListPositionRestrictionsRequest,
) -> AppResult<Vec<PositionRestriction>> {
    store::list_restrictions::<PositionRestrictionData>(pool, request).await
}

pub async fn create_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreatePositionRestrictionRequest,
) -> AppResult<PositionRestriction> {
    store::create_restriction::<PositionRestrictionData>(pool, clock, request).await
}

pub async fn update_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdatePositionRestrictionRequest,
) -> CommandResult<PositionRestriction> {
    store::update_restriction::<PositionRestrictionData>(pool, clock, request).await
}

pub async fn archive_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<PositionRestriction> {
    store::archive_restriction::<PositionRestrictionData>(pool, clock, request).await
}

pub async fn validate_restrictions(
    tx: &mut Transaction<'_, Sqlite>,
    validated: &[crate::positions::Position],
) -> AppResult<()> {
    store::validate_restrictions::<PositionRestrictionData>(
        tx,
        validated.iter().map(|row| row.id.as_str()).collect(),
    )
    .await
}
