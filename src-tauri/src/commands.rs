use crate::{
    availability_pto, coverage,
    database::{self, AppState, DatabaseHealth},
    employee_restrictions::{
        self, CreateRestrictionRequest, EmployeeRestriction, ListRestrictionsRequest,
        UpdateRestrictionRequest,
    },
    employees::{
        self, CreateEmployeeRequest, DeleteEmployeeRequest, Employee, EmployeeDeletion,
        EmploymentDefaults, EmploymentType, IdRequest, ListEmployeesRequest, ResetDefaultsPreview,
        RevisionRequest, UpdateEmployeeRequest,
    },
    error::CommandResult,
    generation, holidays, position_restrictions, positions, schedule_assignments, schedules,
    settings::{self, SettingView, UpdateManagerSettingRequest},
    shift_templates::{
        self, CreateShiftTemplateRequest, ListShiftTemplatesRequest, ShiftTemplate,
        UpdateShiftTemplateRequest,
    },
    shift_time::{self, PreviewShiftTimeRequest, ShiftTimeCalculation},
    template_restrictions::{
        self, CreateTemplateRestrictionRequest, ListTemplateRestrictionsRequest,
        TemplateRestriction, UpdateTemplateRestrictionRequest,
    },
};
use tauri::Manager;

/// Logs a failed command (codes only) and returns its wire result unchanged.
fn logged<T>(command: &'static str, result: CommandResult<T>) -> Result<CommandResult<T>, ()> {
    crate::diagnostics::command(command, &result);
    Ok(result)
}
/// Backup and restore commands log every decided outcome, not only failures.
fn file_operation<T>(
    command: &'static str,
    result: CommandResult<T>,
) -> Result<CommandResult<T>, ()> {
    crate::diagnostics::file_operation(command, &result);
    Ok(result)
}

#[tauri::command]
fn get_startup_status(
    context: tauri::State<'_, crate::startup::StartupContext>,
) -> CommandResult<crate::startup::StartupReport> {
    CommandResult::Success {
        data: context.report(),
        warnings: vec![],
    }
}

/// First launch: creates the database once the manager chooses to, then gives
/// the running app the same state an ordinary startup would have.
#[tauri::command]
async fn create_database(
    app: tauri::AppHandle,
    context: tauri::State<'_, crate::startup::StartupContext>,
) -> Result<CommandResult<crate::startup::StartupReport>, ()> {
    let _creating = context.creation.lock().await;
    let current = context.report();
    // A repeated request after success, or a startup that had a database.
    if !current.needs_creation || app.try_state::<AppState>().is_some() {
        return Ok(CommandResult::Success {
            data: current,
            warnings: vec![],
        });
    }
    let Some(paths) = context.paths.clone() else {
        return logged(
            "create_database",
            CommandResult::Blocked {
                error: crate::error::AppError::new(
                    crate::error::ErrorCode::DatabaseUnavailable,
                    "The application data folder is unavailable, so the database cannot be created.",
                ),
            },
        );
    };
    // Startup's future is not Send, so it runs on a blocking thread through
    // block_on, the same way app setup runs it.
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(crate::startup::start_database(
            paths,
            std::sync::Arc::new(crate::metadata::SystemMetadataClock),
            true,
        ))
    })
    .await;
    let Ok(outcome) = outcome else {
        return logged(
            "create_database",
            CommandResult::Failure {
                error: crate::error::AppError::new(
                    crate::error::ErrorCode::DatabaseUnavailable,
                    "The database could not be created. Close and reopen Shift Happens.",
                ),
            },
        );
    };
    let mut report = outcome.context.report();
    if let Some(state) = outcome.state {
        app.manage(state);
    } else {
        // This attempt's preservation source is not kept. Reopening the app
        // classifies whatever files it left and offers preservation then.
        report.preservation_available = false;
        report.preservation_filename = None;
        report.preservation_unavailable_reason =
            Some("Close and reopen Shift Happens to check the database again.");
    }
    crate::diagnostics::startup(&report);
    context.replace_report(report.clone());
    Ok(CommandResult::Success {
        data: report,
        warnings: vec![],
    })
}

#[tauri::command]
async fn save_preservation_backup(
    context: tauri::State<'_, crate::startup::StartupContext>,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::backup::ManualBackupRequest,
) -> Result<CommandResult<crate::backup::BackupFile>, ()> {
    if request.destination_path.is_none() {
        return Ok(CommandResult::Canceled);
    }
    let Some(source) = &context.source else {
        return file_operation(
            "save_preservation_backup",
            CommandResult::Blocked {
                error: crate::error::AppError::new(
                    crate::error::ErrorCode::BackupSourceInvalid,
                    "This startup source is unavailable for safe preservation. Close the app and preserve its existing files.",
                ),
            },
        );
    };
    file_operation(
        "save_preservation_backup",
        crate::backup::preservation_backup(source, &runtime, request).await,
    )
}

#[tauri::command]
async fn build_print_dto(
    state: tauri::State<'_, AppState>,
    request: crate::exports::PrintRequest,
) -> Result<CommandResult<crate::export_snapshot::ExportSnapshot>, ()> {
    logged(
        "build_print_dto",
        crate::exports::print_snapshot(&state.paths, state.clock.as_ref(), request).await,
    )
}
#[tauri::command]
async fn export_schedule_xlsx(
    state: tauri::State<'_, AppState>,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::exports::ExportRequest,
) -> Result<CommandResult<crate::exports::ExportFile>, ()> {
    logged(
        "export_schedule_xlsx",
        crate::exports::export(
            &state.paths,
            state.clock.clone(),
            runtime.destinations.clone(),
            request,
            crate::export_snapshot::ExportFormat::Xlsx,
        )
        .await,
    )
}
#[tauri::command]
async fn export_schedule_pdf(
    state: tauri::State<'_, AppState>,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::exports::ExportRequest,
) -> Result<CommandResult<crate::exports::ExportFile>, ()> {
    logged(
        "export_schedule_pdf",
        crate::exports::export(
            &state.paths,
            state.clock.clone(),
            runtime.destinations.clone(),
            request,
            crate::export_snapshot::ExportFormat::Pdf,
        )
        .await,
    )
}
#[tauri::command]
async fn export_schedule_ics(
    state: tauri::State<'_, AppState>,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::exports::TextExportRequest,
) -> Result<CommandResult<crate::exports::TextExportFile>, ()> {
    logged(
        "export_schedule_ics",
        crate::exports::export_text(&state.paths, runtime.destinations.clone(), request, "ics")
            .await,
    )
}
#[tauri::command]
async fn export_report_csv(
    state: tauri::State<'_, AppState>,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::exports::TextExportRequest,
) -> Result<CommandResult<crate::exports::TextExportFile>, ()> {
    logged(
        "export_report_csv",
        crate::exports::export_text(&state.paths, runtime.destinations.clone(), request, "csv")
            .await,
    )
}

#[tauri::command]
async fn get_backup_screen(
    app: tauri::AppHandle,
) -> Result<CommandResult<crate::backup::BackupScreen>, ()> {
    let result = if let Some(state) = app.try_state::<AppState>() {
        crate::backup::screen(Some(&state.pool), state.clock.as_ref()).await
    } else if let Some(context) = app.try_state::<crate::startup::StartupContext>()
        && let Some(source) = &context.source
    {
        crate::backup::screen(None, source.clock.as_ref()).await
    } else {
        Err(crate::error::AppError::new(
            crate::error::ErrorCode::BackupSourceInvalid,
            "No classified application database is available for backup.",
        ))
    };
    logged(
        "get_backup_screen",
        match result {
            Ok((data, warnings)) => CommandResult::Success { data, warnings },
            Err(error) => CommandResult::Failure { error },
        },
    )
}

#[tauri::command]
async fn create_manual_backup(
    app: tauri::AppHandle,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::backup::ManualBackupRequest,
) -> Result<CommandResult<crate::backup::BackupFile>, ()> {
    if request.destination_path.is_none() {
        return Ok(CommandResult::Canceled);
    }
    let result = if let Some(state) = app.try_state::<AppState>() {
        crate::backup::manual_backup(
            state.paths.main.clone(),
            Some(&state.pool),
            state.clock.clone(),
            &runtime,
            request,
        )
        .await
    } else {
        CommandResult::Blocked {
            error: crate::error::AppError::new(
                crate::error::ErrorCode::BackupSourceInvalid,
                "No classified application database is available for backup.",
            ),
        }
    };
    file_operation("create_manual_backup", result)
}

fn restore_paths(app: &tauri::AppHandle) -> Option<crate::database::DatabasePaths> {
    if let Some(state) = app.try_state::<AppState>() {
        return Some(state.paths.clone());
    }
    app.try_state::<crate::startup::StartupContext>()
        .and_then(|context| context.paths.clone())
}
/// The running app's clock, or the system clock while startup is blocked.
fn restore_clock(state: Option<&AppState>) -> std::sync::Arc<dyn crate::metadata::MetadataClock> {
    match state {
        Some(state) => state.clock.clone(),
        None => std::sync::Arc::new(crate::metadata::SystemMetadataClock),
    }
}
fn restore_unavailable<T>() -> CommandResult<T> {
    CommandResult::Blocked {
        error: crate::error::AppError::new(
            crate::error::ErrorCode::RestoreFailed,
            "The application data folder is unavailable, so a backup cannot be restored.",
        ),
    }
}

#[tauri::command]
async fn stage_database_restore(
    app: tauri::AppHandle,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::restore::StageRestoreRequest,
) -> Result<CommandResult<crate::restore::RestorePreview>, ()> {
    if request.source_path.is_none() {
        return Ok(CommandResult::Canceled);
    }
    let Some(paths) = restore_paths(&app) else {
        return file_operation("stage_database_restore", restore_unavailable());
    };
    let state = app.try_state::<AppState>();
    let clock = restore_clock(state.as_deref());
    file_operation(
        "stage_database_restore",
        crate::restore::stage(&paths, state.is_some(), clock, &runtime, request).await,
    )
}

#[tauri::command]
async fn apply_database_restore(
    app: tauri::AppHandle,
    runtime: tauri::State<'_, crate::backup::BackupRuntime>,
    request: crate::restore::ApplyRestoreRequest,
) -> Result<CommandResult<crate::restore::RestoreScheduled>, ()> {
    let Some(paths) = restore_paths(&app) else {
        return file_operation("apply_database_restore", restore_unavailable());
    };
    let state = app.try_state::<AppState>();
    let clock = restore_clock(state.as_deref());
    let outcome = crate::restore::apply(
        &paths,
        state.as_ref().map(|state| &state.pool),
        clock,
        &runtime,
        request,
    )
    .await;
    if let Some(guard) = outcome.restart {
        // Let this response reach the window first, and leave the reason for a
        // failure on screen long enough to read. A restart requested from a
        // command runs the normal exit path, which releases the single-instance
        // mutex before the next process starts and applies the restore.
        let delay = if matches!(outcome.result, CommandResult::Success { .. }) {
            std::time::Duration::from_millis(750)
        } else {
            std::time::Duration::from_secs(10)
        };
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(delay);
            handle.request_restart();
            drop(guard);
        });
    }
    file_operation("apply_database_restore", outcome.result)
}

#[tauri::command]
// Tauri requires Result for asynchronous borrowed State. The outer Ok transports
// the tagged wire result unchanged; service errors remain inside CommandResult.
async fn get_settings(
    state: tauri::State<'_, AppState>,
) -> Result<CommandResult<Vec<SettingView>>, ()> {
    logged(
        "get_settings",
        settings::get_settings(&state.pool).await.into(),
    )
}

#[tauri::command]
async fn get_database_health(
    state: tauri::State<'_, AppState>,
) -> Result<CommandResult<DatabaseHealth>, ()> {
    logged(
        "get_database_health",
        database::get_database_health(&state.paths).await.into(),
    )
}

#[tauri::command]
fn get_employment_defaults(
    _state: tauri::State<'_, AppState>,
    employment_type: EmploymentType,
) -> CommandResult<EmploymentDefaults> {
    CommandResult::Success {
        data: employees::employment_defaults(employment_type),
        warnings: Vec::new(),
    }
}

#[tauri::command]
async fn get_published_changes(
    state: tauri::State<'_, AppState>,
    request: RevisionRequest,
) -> Result<CommandResult<crate::roster_review::RosterChanges>, ()> {
    logged(
        "get_published_changes",
        crate::roster_review::compare(
            &state.pool,
            request,
            crate::roster_review::Baseline::Published,
        )
        .await
        .into(),
    )
}
#[tauri::command]
async fn get_reopened_roster(
    state: tauri::State<'_, AppState>,
    request: RevisionRequest,
) -> Result<CommandResult<crate::roster_review::RosterChanges>, ()> {
    logged(
        "get_reopened_roster",
        crate::roster_review::compare(
            &state.pool,
            request,
            crate::roster_review::Baseline::Reopened,
        )
        .await
        .into(),
    )
}
#[tauri::command]
async fn get_pto_impact(
    state: tauri::State<'_, AppState>,
    request: availability_pto::PtoData,
    edited_id: Option<String>,
    count_only: Option<bool>,
) -> Result<CommandResult<crate::roster_review::ImpactReview>, ()> {
    logged(
        "get_pto_impact",
        crate::roster_review::impact(&state.pool, request, edited_id, count_only.unwrap_or(false))
            .await
            .into(),
    )
}

#[tauri::command]
fn preview_shift_time(
    _state: tauri::State<'_, AppState>,
    request: PreviewShiftTimeRequest,
) -> CommandResult<ShiftTimeCalculation> {
    shift_time::calculate_shift_time(&request.start_time, &request.end_time).into()
}

#[tauri::command]
async fn get_date_coverage(
    state: tauri::State<'_, AppState>,
    date: String,
) -> Result<CommandResult<crate::date_coverage::Day>, ()> {
    logged(
        "get_date_coverage",
        crate::date_coverage::get(&state.pool, &date).await.into(),
    )
}

#[tauri::command]
async fn upcoming_entries(
    state: tauri::State<'_, AppState>,
    employee_id: String,
    today: String,
) -> Result<CommandResult<Vec<availability_pto::UpcomingEntry>>, ()> {
    logged(
        "upcoming_entries",
        availability_pto::upcoming_entries(&state.pool, employee_id, today)
            .await
            .into(),
    )
}

#[tauri::command]
async fn preview_holiday_date(
    _state: tauri::State<'_, AppState>,
    request: holidays::DatePreviewRequest,
) -> Result<CommandResult<holidays::DatePreview>, ()> {
    logged(
        "preview_holiday_date",
        holidays::preview_date(request).into(),
    )
}

#[tauri::command]
async fn get_current_schedule(
    state: tauri::State<'_, AppState>,
) -> Result<CommandResult<schedules::CurrentSchedule>, ()> {
    logged(
        "get_current_schedule",
        schedules::get_current(&state.pool).await.into(),
    )
}

#[tauri::command]
async fn validate_schedule(
    state: tauri::State<'_, AppState>,
    request: IdRequest,
) -> Result<CommandResult<crate::validation::ValidationResult>, ()> {
    logged(
        "validate_schedule",
        crate::validation::validate_schedule(&state.paths, &request.id)
            .await
            .into(),
    )
}

#[tauri::command]
async fn build_print_pages(
    state: tauri::State<'_, AppState>,
    request: crate::print_pages::PagesRequest,
) -> Result<CommandResult<crate::print_pages::PrintPages>, ()> {
    logged(
        "build_print_pages",
        crate::print_pages::build(&state.paths, request)
            .await
            .into(),
    )
}

#[tauri::command]
async fn preview_rule_changes(
    state: tauri::State<'_, AppState>,
    request: crate::validation_snapshot::RulePreviewRequest,
) -> Result<CommandResult<crate::validation::ValidationResult>, ()> {
    logged(
        "preview_rule_changes",
        crate::validation_snapshot::preview_rule_changes(&state.paths, request)
            .await
            .into(),
    )
}

#[tauri::command]
async fn get_schedule_dashboard(
    state: tauri::State<'_, AppState>,
    include_older: Option<bool>,
    include_employee_minutes: Option<bool>,
) -> Result<CommandResult<schedules::ScheduleDashboard>, ()> {
    logged(
        "get_schedule_dashboard",
        schedules::dashboard(
            &state.pool,
            include_older.unwrap_or(false),
            include_employee_minutes.unwrap_or(false),
        )
        .await
        .into(),
    )
}

// Standard commands forward one request to a service. Only services that
// need a timestamp take the clock. Keep special signatures explicit above.
macro_rules! desktop_commands {
    ($($name:ident $(($request:ty) -> $response:ty => $service:path $([$clock:ident])?)?,)*) => {
        $($(
            #[tauri::command]
            async fn $name(
                state: tauri::State<'_, AppState>,
                request: $request,
            ) -> Result<CommandResult<$response>, ()> {
                let result = $service(&state.pool, $(state.$clock.as_ref(),)? request).await;
                logged(stringify!($name), result.into())
            }
        )?)*

        pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
            builder.invoke_handler(tauri::generate_handler![$($name),*])
        }
    };
}

include!("../command_list.rs");
