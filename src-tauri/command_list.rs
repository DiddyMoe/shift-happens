// Shared by build.rs (command names) and commands.rs (Tauri handlers).
// A bare name has a custom handler. Other entries declare the request,
// response, and service to call with the database pool and optional clock.
desktop_commands! {
    get_startup_status,
    create_database,
    save_preservation_backup,
    build_print_dto,
    build_print_pages,
    export_schedule_xlsx,
    export_schedule_pdf,
    export_schedule_ics,
    export_report_csv,
    get_backup_screen,
    create_manual_backup,
    stage_database_restore,
    apply_database_restore,

    validate_schedule,
    preview_rule_changes,
    finalize_schedule(schedules::FinalizeScheduleRequest) -> schedules::FinalizationOutcome
        => schedules::finalize_schedule [clock],
    list_accepted_findings(crate::accepted_findings::List) -> Vec<crate::accepted_findings::AcceptedFinding>
        => crate::accepted_findings::list,
    save_accepted_findings(crate::accepted_findings::Save) -> Vec<crate::accepted_findings::AcceptedFinding>
        => crate::accepted_findings::save [clock],
    remove_accepted_findings(crate::accepted_findings::Remove) -> ()
        => crate::accepted_findings::remove,
    get_schedule_dashboard,
    get_shortfall_matches(crate::editor_analysis::ShortfallRequest) -> crate::editor_analysis::ShortfallPage
        => crate::editor_analysis::shortfall_matches,
    get_assignment_candidates(crate::schedule_editor::CandidatesRequest) -> crate::schedule_editor::Candidates
        => crate::schedule_editor::candidates,
    get_editor_history(crate::schedule_editor::HistoryRequest) -> crate::schedule_editor::EditorSnapshot
        => crate::schedule_editor::history,
    edit_schedule_assignment(crate::schedule_editor::ActionRequest) -> crate::schedule_editor::EditorOutcome
        => crate::schedule_editor::edit [clock],
    swap_schedule_assignments(crate::schedule_editor::SwapRequest) -> crate::schedule_editor::EditorOutcome
        => crate::schedule_editor::swap [clock],
    edit_schedule_assignment_pair(crate::schedule_editor::PairRequest) -> crate::schedule_editor::EditorOutcome
        => crate::schedule_editor::edit_pair [clock],
    replay_schedule_assignment(crate::schedule_editor::ReplayRequest) -> crate::schedule_editor::EditorOutcome
        => crate::schedule_editor::replay [clock],
    add_schedule_shift(crate::schedule_editor::AddShiftRequest) -> crate::schedule_editor::EditorOutcome
        => crate::schedule_editor::add_shift [clock],
    remove_schedule_shift(crate::schedule_editor::RemoveShiftRequest) -> crate::schedule_editor::RemovedShift
        => crate::schedule_editor::remove_shift [clock],

    generate_schedule(generation::GenerateScheduleRequest) -> generation::GenerationResult
        => generation::generate_schedule [clock],
    restore_draft_snapshot(crate::schedule_editor::SnapshotRequest) -> crate::schedule_editor::SnapshotResult
        => crate::schedule_editor::restore_snapshot [clock],
    rebuild_schedule(generation::RebuildRequest) -> generation::RebuildResult
        => generation::rebuild_schedule [clock],
    preview_week_copy(crate::week_copy::Request) -> crate::week_copy::Preview
        => crate::week_copy::preview,
    create_week_copy(crate::week_copy::Confirm) -> schedules::Schedule
        => crate::week_copy::create [clock],
    read_schedule_workbook(crate::schedule_import::ReadRequest) -> crate::schedule_import::Workbook
        => crate::schedule_import::read,
    preview_schedule_import(crate::schedule_import::Request) -> crate::schedule_import::Preview
        => crate::schedule_import::preview [clock],
    create_schedule_import(crate::schedule_import::Confirm) -> schedules::Schedule
        => crate::schedule_import::create [clock],
    list_import_names(crate::schedule_import::NamesRequest) -> Vec<crate::schedule_import::NameLink>
        => crate::schedule_import::list_names,
    remove_import_name(crate::schedule_import::RemoveNameRequest) -> ()
        => crate::schedule_import::remove_name,
    get_generation_readiness(generation::GenerationReadinessRequest) -> crate::generation_inputs::GenerationReadiness
        => generation::get_generation_readiness,

    list_schedules(schedules::ListSchedulesRequest) -> Vec<schedules::Schedule>
        => schedules::list_schedules,
    get_schedule(IdRequest) -> schedules::Schedule
        => schedules::get_schedule,
    list_schedule_assignments(schedule_assignments::AssignmentListRequest) -> Vec<schedule_assignments::AssignmentView>
        => schedule_assignments::list_assignments,
    get_shift_counts(schedules::ShiftCountsRequest) -> Vec<schedules::ShiftCount>
        => schedules::shift_counts,
    update_schedule(schedules::UpdateScheduleRequest) -> schedules::Schedule
        => schedules::update_schedule [clock],
    reopen_schedule(schedules::ReopenScheduleRequest) -> schedules::Schedule
        => schedules::reopen_schedule [clock],
    archive_schedule(RevisionRequest) -> schedules::Schedule
        => schedules::archive_schedule [clock],
    delete_schedule(schedules::DeleteScheduleRequest) -> schedules::ScheduleDeletion
        => schedules::delete_schedule [clock],
    get_current_schedule,
    set_current_schedule(schedules::SetCurrentScheduleRequest) -> schedules::CurrentSchedule
        => schedules::set_current [clock],
    clear_current_schedule(schedules::ClearCurrentScheduleRequest) -> schedules::CurrentSchedule
        => schedules::clear_current [clock],

    create_holiday(holidays::CreateHolidayRequest) -> holidays::Holiday
        => holidays::create_holiday [clock],
    get_holiday(IdRequest) -> holidays::Holiday
        => holidays::get_holiday,
    list_holidays(holidays::ListHolidaysRequest) -> Vec<holidays::HolidayListEntry>
        => holidays::list_holidays,
    update_holiday(holidays::UpdateHolidayRequest) -> holidays::Holiday
        => holidays::update_holiday [clock],
    archive_holiday(RevisionRequest) -> holidays::Holiday
        => holidays::archive_holiday [clock],
    preview_holiday_date,
    preview_holiday_rotation(holidays::RotationPreviewRequest) -> holidays::RotationPreview
        => holidays::preview_rotation,
    read_holiday_collisions(holidays::HolidayWindow) -> holidays::CollisionPreview
        => holidays::read_collisions,

    create_availability_entry(availability_pto::CreateAvailabilityRequest) -> availability_pto::AvailabilityEntry
        => availability_pto::create_availability [clock],
    get_availability_entry(IdRequest) -> availability_pto::AvailabilityEntry
        => availability_pto::get_availability,
    list_availability_entries(availability_pto::ListAvailabilityRequest) -> Vec<availability_pto::AvailabilityEntry>
        => availability_pto::list_availability,
    upcoming_entries,
    update_availability_entry(availability_pto::UpdateAvailabilityRequest) -> availability_pto::AvailabilityEntry
        => availability_pto::update_availability [clock],
    archive_availability_entry(RevisionRequest) -> availability_pto::AvailabilityEntry
        => availability_pto::archive_availability [clock],
    create_pto_entry(availability_pto::CreatePtoRequest) -> availability_pto::PtoEntry
        => availability_pto::create_pto [clock],
    get_pto_entry(IdRequest) -> availability_pto::PtoEntry
        => availability_pto::get_pto,
    list_pto_entries(availability_pto::ListPtoRequest) -> Vec<availability_pto::PtoEntry>
        => availability_pto::list_pto,
    update_pto_entry(availability_pto::UpdatePtoRequest) -> availability_pto::PtoEntry
        => availability_pto::update_pto [clock],
    archive_pto_entry(RevisionRequest) -> availability_pto::PtoEntry
        => availability_pto::archive_pto [clock],

    get_settings,
    update_manager_setting(UpdateManagerSettingRequest) -> SettingView
        => settings::update_manager_setting [clock],
    get_database_health,

    get_employment_defaults,

    get_boundary_shifts(crate::roster_review::BoundaryRequest) -> crate::roster_review::Boundary
        => crate::roster_review::boundary,
    get_fairness_history(crate::roster_review::HistoryRequest) -> Vec<crate::roster_review::DailyWork>
        => crate::roster_review::history,
    get_coverage_history(crate::roster_review::HistoryRequest) -> crate::roster_review::CoverageHistory
        => crate::roster_review::coverage_history,
    update_roster_publication(crate::roster_review::PublicationRequest) -> Option<String>
        => crate::roster_review::update_publication,
    get_published_changes,
    get_reopened_roster,
    get_pto_impact,
    preview_availability_series(crate::employees::RevisionRequest) -> Vec<availability_pto::Occurrence>
        => availability_pto::preview_series,
    create_availability_series(availability_pto::SeriesRequest) -> availability_pto::AvailabilityEntry
        => availability_pto::create_series [clock],

    preview_employee_import(crate::roster_import::Source) -> crate::roster_import::Preview
        => crate::roster_import::preview,
    create_employee_batch(Vec<crate::roster_import::Selection>) -> usize
        => crate::roster_import::commit [clock],
    create_employee(CreateEmployeeRequest) -> Employee
        => employees::create_employee [clock],
    get_employee(IdRequest) -> Employee
        => employees::get_employee,
    list_employees(ListEmployeesRequest) -> Vec<Employee>
        => employees::list_employees,
    update_employee(UpdateEmployeeRequest) -> Employee
        => employees::update_employee [clock],
    archive_employee(RevisionRequest) -> Employee
        => employees::archive_employee [clock],
    delete_employee(DeleteEmployeeRequest) -> EmployeeDeletion
        => employees::delete_employee,
    preview_employment_defaults(RevisionRequest) -> ResetDefaultsPreview
        => employees::preview_employment_defaults,
    reset_employment_defaults(RevisionRequest) -> Employee
        => employees::reset_employment_defaults [clock],

    create_employee_restriction(CreateRestrictionRequest) -> EmployeeRestriction
        => employee_restrictions::create_restriction [clock],
    list_employee_restrictions(ListRestrictionsRequest) -> Vec<EmployeeRestriction>
        => employee_restrictions::list_restrictions,
    update_employee_restriction(UpdateRestrictionRequest) -> EmployeeRestriction
        => employee_restrictions::update_restriction [clock],
    archive_employee_restriction(RevisionRequest) -> EmployeeRestriction
        => employee_restrictions::archive_restriction [clock],

    preview_shift_time,
    create_shift_template(CreateShiftTemplateRequest) -> ShiftTemplate
        => shift_templates::create_template [clock],
    get_shift_template(IdRequest) -> ShiftTemplate
        => shift_templates::get_template,
    list_shift_templates(ListShiftTemplatesRequest) -> Vec<ShiftTemplate>
        => shift_templates::list_templates,
    update_shift_template(UpdateShiftTemplateRequest) -> ShiftTemplate
        => shift_templates::update_template [clock],
    archive_shift_template(RevisionRequest) -> ShiftTemplate
        => shift_templates::archive_template [clock],
    create_employee_shift_template_restriction(CreateTemplateRestrictionRequest) -> TemplateRestriction
        => template_restrictions::create_restriction [clock],
    list_employee_shift_template_restrictions(ListTemplateRestrictionsRequest) -> Vec<TemplateRestriction>
        => template_restrictions::list_restrictions,
    update_employee_shift_template_restriction(UpdateTemplateRestrictionRequest) -> TemplateRestriction
        => template_restrictions::update_restriction [clock],
    archive_employee_shift_template_restriction(RevisionRequest) -> TemplateRestriction
        => template_restrictions::archive_restriction [clock],

    create_shift_position(positions::CreatePositionRequest) -> positions::Position
        => positions::create_position [clock],
    get_shift_position(IdRequest) -> positions::Position
        => positions::get_position,
    list_shift_positions(positions::ListPositionsRequest) -> Vec<positions::Position>
        => positions::list_positions,
    update_shift_position(positions::UpdatePositionRequest) -> positions::Position
        => positions::update_position [clock],
    archive_shift_position(RevisionRequest) -> positions::Position
        => positions::archive_position [clock],

    create_coverage_template(coverage::CreateCoverageTemplateRequest) -> coverage::CoverageTemplate
        => coverage::create_template [clock],
    list_coverage_templates(coverage::ListCoverageTemplatesRequest) -> Vec<coverage::CoverageTemplate>
        => coverage::list_templates,
    update_coverage_template(coverage::UpdateCoverageTemplateRequest) -> coverage::CoverageTemplate
        => coverage::update_template [clock],
    archive_coverage_template(RevisionRequest) -> coverage::CoverageTemplate
        => coverage::archive_template [clock],
    get_date_coverage,
    get_set_schedule(crate::set_schedules::Get) -> crate::set_schedules::SetSchedule
        => crate::set_schedules::get,
    update_set_schedule(crate::set_schedules::Update) -> crate::set_schedules::SetSchedule
        => crate::set_schedules::update,
    update_date_coverage(crate::date_coverage::Update) -> ()
        => crate::date_coverage::update,
    swap_position_order([RevisionRequest; 2]) -> ()
        => positions::swap_order [clock],
    create_coverage_item(coverage::CreateCoverageItemRequest) -> coverage::CoverageItem
        => coverage::create_item [clock],
    list_coverage_items(coverage::ListCoverageItemsRequest) -> Vec<coverage::CoverageItem>
        => coverage::list_items,
    update_coverage_item(coverage::UpdateCoverageItemRequest) -> coverage::CoverageItem
        => coverage::update_item [clock],
    archive_coverage_item(RevisionRequest) -> coverage::CoverageItem
        => coverage::archive_item [clock],

    create_employee_position_restriction(position_restrictions::CreatePositionRestrictionRequest) -> position_restrictions::PositionRestriction
        => position_restrictions::create_restriction [clock],
    list_employee_position_restrictions(position_restrictions::ListPositionRestrictionsRequest) -> Vec<position_restrictions::PositionRestriction>
        => position_restrictions::list_restrictions,
    update_employee_position_restriction(position_restrictions::UpdatePositionRestrictionRequest) -> position_restrictions::PositionRestriction
        => position_restrictions::update_restriction [clock],
    archive_employee_position_restriction(RevisionRequest) -> position_restrictions::PositionRestriction
        => position_restrictions::archive_restriction [clock],
    set_default_coverage_template(coverage::SetDefaultCoverageTemplateRequest) -> coverage::CoverageTemplate
        => coverage::set_default_template [clock],
    preview_coverage_interval(coverage::PreviewCoverageIntervalRequest) -> coverage::CoverageIntervalPreview
        => coverage::preview_interval,
}
