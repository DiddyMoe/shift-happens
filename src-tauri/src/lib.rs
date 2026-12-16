pub mod availability_pto;
pub mod availability_rules;
pub mod backup;
pub mod backup_cli;
mod backup_sqlite;
mod cli;
mod commands;
pub mod coverage;
pub mod database;
mod date_coverage;
mod diagnostics;
mod editor_analysis;
mod editor_history;
pub mod employee_restrictions;
pub mod employees;
pub mod entry_intervals;
pub mod error;
pub mod export_cli;
mod export_pdf;
mod export_snapshot;
mod export_xlsx;
mod exports;
pub mod generation;
pub mod generation_diagnostic;
mod generation_inputs;
pub mod generation_snapshot;
pub mod holidays;
pub mod local_values;
pub mod metadata;
pub mod position_restrictions;
pub mod positions;
pub mod records;
mod restore;
mod roster_import;
mod roster_labels;
mod roster_review;
pub mod rule_facts;
pub mod safe_destination;
pub mod schedule_assignments;
pub mod schedule_editor;
mod schedule_import;
mod schedule_sources;
pub mod schedule_write;
pub mod schedules;
mod scheduling_rules;
mod set_schedules;
pub mod settings;
pub mod shift_templates;
pub mod shift_time;
mod startup;
mod target_restrictions;
pub mod template_restrictions;
pub mod text;
pub mod validation;
mod validation_snapshot;
mod week_copy;
mod workbook;

use tauri::Manager;

// The pinned single-instance plugin forwards a second launch and exits 0
// before setup, even for CLI requests. Look up its Windows message target
// first so an already running app doesn't look like a successful backup.
// This check can only reject work. The plugin and directory lock still run.
#[cfg(windows)]
#[allow(unsafe_code, reason = "one Windows call with no safe wrapper")]
fn instance_window_exists(identifier: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW;
    let wide = |s: String| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let class = wide(format!("{identifier}-sic"));
    let name = wide(format!("{identifier}-siw"));
    // SAFETY: Both arguments are live, null-terminated UTF-16 strings.
    unsafe { !FindWindowW(class.as_ptr(), name.as_ptr()).is_null() }
}

fn cli_busy() -> ! {
    cli_blocked(&error::AppError::new(
        error::ErrorCode::DatabaseBusy,
        "The command did not run. Close Shift Happens or wait for the other command to finish, then retry.",
    ))
}

fn cli_blocked(error: &error::AppError) -> ! {
    use std::io::Write;
    let _ = writeln!(
        std::io::stderr(),
        "{}",
        serde_json::json!({ "status": "blocked", "error": error })
    );
    std::process::exit(1)
}

pub fn run() {
    let context = tauri::generate_context!();
    let cli = cli::local_cli();
    #[cfg(windows)]
    if cli.is_some() && instance_window_exists(&context.config().identifier) {
        cli_busy();
    }
    diagnostics::use_fallback_directory(&context.config().identifier);
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        diagnostics::panic(info);
        default_hook(info);
    }));
    // The first plugin exits a second process before setup or any database work.
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let focused = window
                    .unminimize()
                    .and_then(|()| window.show())
                    .and_then(|()| window.set_focus());
                if focused.is_err() {
                    diagnostics::event("window_focus_failed");
                }
            }
        }));
    let builder = commands::register(builder)
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let resolved = database::resolve_database_paths(
                || {
                    app.path().app_local_data_dir().map_err(|_| {
                        error::AppError::new(
                            error::ErrorCode::DatabaseUnavailable,
                            "The application data directory is unavailable.",
                        )
                    })
                },
                cfg!(debug_assertions),
            );
            // The plugin lets through a launch that races the first instance's
            // startup, before that instance can take forwarded launches. The
            // directory lock decides ownership before any CLI, window or
            // database work, so the losing launch exits without a window.
            let resolved = resolved.and_then(|paths| match database::lock_directory(&paths)? {
                Some(lock) => {
                    app.manage(lock);
                    Ok(paths)
                }
                None => {
                    diagnostics::event("second_instance_exited");
                    app.handle().cleanup_before_exit();
                    if cli.is_some() {
                        cli_busy();
                    }
                    std::process::exit(0);
                }
            });
            // Existing explicit local CLI operations also pass the first-party
            // instance gate; a second launch cannot bypass it with arguments.
            if let Some(run) = cli {
                if let Err(error) = &resolved {
                    app.handle().cleanup_before_exit();
                    cli_blocked(error);
                }
                run();
                app.handle().cleanup_before_exit();
                std::process::exit(0);
            }
            // The main window is configured with `create: false` for this order.
            let window = app.config().app.windows.iter().find(|w| w.label == "main");
            let window = window.ok_or("The main window is not configured.")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), window)?.build()?;
            app.manage(backup::BackupRuntime::default());
            let context = match resolved {
                Ok(paths) => {
                    diagnostics::use_database_directory(&paths.directory);
                    // An absent database waits for the first-launch screen.
                    let outcome = tauri::async_runtime::block_on(startup::start_database(
                        paths,
                        std::sync::Arc::new(metadata::SystemMetadataClock),
                        false,
                    ));
                    if let Some(state) = outcome.state {
                        app.manage(state);
                    }
                    outcome.context
                }
                Err(error) => startup::StartupContext::unresolved(error),
            };
            diagnostics::startup(&context.report());
            app.manage(context);
            diagnostics::mark_started();
            // A blocked database still has a main shell and preservation IPC.
            Ok(())
        });
    // Tauri's event loop exits the process itself. Returning here means Tauri
    // could not build, or its event loop panicked: window creation (WebView2)
    // runs inside the loop and panics on failure.
    let failure = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| builder.run(context)));
    let started = diagnostics::started();
    let logged = match &failure {
        Ok(Ok(())) => return,
        Ok(Err(error)) => diagnostics::runtime_failure(started, Some(&format!("{error:?}"))),
        Err(_) => diagnostics::runtime_failure(started, None),
    };
    show_failure(started, logged);
    std::process::exit(1);
}

/// Release builds have no console, so without this the app would vanish silently.
#[cfg_attr(
    windows,
    allow(unsafe_code, reason = "one Windows call with no safe wrapper")
)]
fn show_failure(started: bool, logged: bool) {
    let mut text = String::from(if started {
        "Shift Happens stopped unexpectedly. Open it again to continue."
    } else {
        "Shift Happens couldn't start. Try opening it again. If it still doesn't start, restart Windows and try once more."
    });
    if logged && let Some(file) = diagnostics::log_file() {
        text.push_str("\n\nDetails were saved to the log:\n");
        text.push_str(&safe_destination::display_path(&file));
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MessageBoxW,
        };
        let wide = |value: &str| -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() };
        let (text, caption) = (wide(&text), wide("Shift Happens"));
        // A new thread owns no windows, so the box's modal loop cannot dispatch
        // messages into the stopped event loop's windows on this thread.
        let shown = std::thread::spawn(move || {
            // SAFETY: both strings are live, null-terminated UTF-16; no owner window.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    text.as_ptr(),
                    caption.as_ptr(),
                    MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
                );
            }
        });
        let _ = shown.join();
    }
    #[cfg(not(windows))]
    eprintln!("{text}");
}
