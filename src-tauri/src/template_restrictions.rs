use crate::{
    employees::{
        ActiveStatus, IdRequest, RevisionRequest, normalize_optional_notes, read_employee,
    },
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::MetadataClock,
    shift_templates::read_template,
    target_restrictions::{self as store, Target},
    text::normalize_required_text,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};

pub use store::RestrictionType as TemplateRestrictionType;
pub type TemplateRestriction = store::Restriction<TemplateRestrictionData>;
pub type CreateTemplateRestrictionRequest = store::CreateRequest<TemplateRestrictionData>;
pub type UpdateTemplateRestrictionRequest = store::UpdateRequest<TemplateRestrictionData>;
pub type ListTemplateRestrictionsRequest = store::ListRequest;
pub(crate) use store::verify_restriction;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(deny_unknown_fields)]
pub struct TemplateRestrictionData {
    pub shift_template_id: String,
    pub restriction_type: TemplateRestrictionType,
    pub active_status: ActiveStatus,
    pub notes: Option<String>,
}
impl Target for TemplateRestrictionData {
    store::restriction_sql!("employee_shift_template_restrictions", "shift_template_id");

    const INVALID: &str = "A stored template restriction is invalid.";
    const NONCANONICAL: &str =
        "A stored template restriction requires investigation; it has not been changed.";
    const MISSING: &str = "The template restriction could not be found.";
    const EXISTS: &str = "An active restriction already exists for this employee and template. Edit it or make it inactive first.";
    const STALE: &str = "Reload the template restriction before saving.";
    const MISSING_SOURCE: &str = "The shift template could not be found.";
    fn normalized(mut self) -> AppResult<Self> {
        // IDs identify a stored row; do not silently trim into a different reference.
        if normalize_required_text(&self.shift_template_id)? != self.shift_template_id {
            return Err(AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose a saved shift template.",
            ));
        }
        self.notes = normalize_optional_notes(self.notes)?;
        Ok(self)
    }

    fn target_id(&self) -> &str {
        &self.shift_template_id
    }
    fn into_target_id(self) -> String {
        self.shift_template_id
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
        let template = read_template(tx, self.target_id()).await?;
        if employee.archived_at.is_some() || employee.data.active_status != ActiveStatus::Active {
            let mut error = AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose an active, non-archived employee before adding or reactivating a template restriction.",
            );
            error.context.id = Some(employee.id);
            return Err(error);
        }
        if template.archived_at.is_some() || template.data.active_status != ActiveStatus::Active {
            let mut error = AppError::new(
                ErrorCode::InvalidRestriction,
                "Choose an active, non-archived template before adding or reactivating a template restriction.",
            );
            error.context.id = Some(template.id);
            return Err(error);
        }
        Ok(())
    }
}

pub async fn get_restriction(
    pool: &SqlitePool,
    request: IdRequest,
) -> AppResult<TemplateRestriction> {
    store::get_restriction::<TemplateRestrictionData>(pool, request).await
}

pub async fn list_restrictions(
    pool: &SqlitePool,
    request: ListTemplateRestrictionsRequest,
) -> AppResult<Vec<TemplateRestriction>> {
    store::list_restrictions::<TemplateRestrictionData>(pool, request).await
}

pub async fn create_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreateTemplateRestrictionRequest,
) -> AppResult<TemplateRestriction> {
    store::create_restriction::<TemplateRestrictionData>(pool, clock, request).await
}

pub async fn update_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdateTemplateRestrictionRequest,
) -> CommandResult<TemplateRestriction> {
    store::update_restriction::<TemplateRestrictionData>(pool, clock, request).await
}

pub async fn archive_restriction(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<TemplateRestriction> {
    store::archive_restriction::<TemplateRestrictionData>(pool, clock, request).await
}

pub async fn validate_restrictions(
    tx: &mut Transaction<'_, Sqlite>,
    validated: &[crate::shift_templates::ShiftTemplate],
) -> AppResult<()> {
    store::validate_restrictions::<TemplateRestrictionData>(
        tx,
        validated.iter().map(|row| row.id.as_str()).collect(),
    )
    .await
}
