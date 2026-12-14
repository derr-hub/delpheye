mod admin;
mod locks;
mod boot;
mod cleanup;
mod companion;
mod cpu;
mod disk;
mod effects;
mod events;
mod errlog;
mod eye;
mod feedback;
mod gamemode;
mod games;
mod history;
mod home;
mod journal;
mod leftovers;
mod metrics;
mod modules;
mod monitor;
mod network;
mod headphones;
mod overlay;
mod widgets;
mod pcmap;
mod privacy;
mod processes;
mod report;
mod restore;
mod router;
mod scheduler;
mod security;
mod settings;
mod space;
mod startup;
mod system;
mod timeline;
mod updates;
mod watcher;
mod wifi;

use tauri::Manager;

/// Opens the main window from its configuration.
///
/// Debug builds started with `DELPHEYE_DEVTOOLS_PORT` expose the page to developer tools on
/// that port, so the app can be checked end to end — including when it runs as administrator,
/// where WebView2 ignores its own environment variables.
fn open_main_window(app: &tauri::App) -> tauri::Result<()> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().expect("main window in tauri.conf.json");
    #[allow(unused_mut)]
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("DELPHEYE_DEVTOOLS_PORT").ok().filter(|p| p.parse::<u16>().is_ok()) {
        // Replacing the browser arguments drops Tauri's defaults, so they are repeated here.
        builder = builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
        ));
    }
    // Windows 11 draws the Mica material (the desktop wallpaper, heavily blurred and tinted)
    // behind the window; the interface lets it show through the title bar and navigation.
    if system::supports_mica() {
        builder = builder
            .transparent(true)
            .background_color(tauri::utils::config::Color(0, 0, 0, 0))
            .effects(tauri::utils::config::WindowEffectsConfig { effects: vec![tauri::utils::WindowEffect::Mica], ..Default::default() });
    }
    let window = builder.build()?;
    system::set_mica(system::supports_mica() && window.is_visible().is_ok());
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A copy started to replace this one (with administrator rights) waits for it to close first,
    // or the single-instance check below would hand over to the copy that is about to exit.
    // The watchdog copy only waits for DelphEye to end; it never opens a window.
    if security::watchdog::maybe_run() {
        return;
    }
    // "Always as administrator": this copy hands over to the elevated task and ends.
    if admin::maybe_hand_off() {
        return;
    }
    if let Some(pid) = std::env::args().find_map(|a| a.strip_prefix("--after=").and_then(|p| p.parse::<u32>().ok())) {
        system::wait_for_exit(pid, 8000);
    }
    errlog::install_panic_hook();
    errlog::write("app", "started");
    tauri::Builder::default()
        // Only one DelphEye: starting it again brings the open window forward.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|a| a == "--background") {
                watcher::show_main(app);
            }
            // "Who is holding this?" from Explorer's menu while DelphEye runs.
            locks::asked(app, &args);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, shortcut, event| overlay::on_shortcut(app, shortcut, event.state())).build())
        .manage(cleanup::CleanupState::default())
        .manage(disk::DiskState::default())
        .manage(leftovers::LeftoversState::default())
        .manage(startup::StartupState::default())
        .manage(monitor::MonitorState::default())
        .manage(security::SecurityState::default())
        .manage(security::guard::GuardState::default())
        .manage(updates::UpdatesState::default())
        .manage(router::RouterState::default())
        .manage(watcher::WatcherState::default())
        .manage(companion::CompanionState::default())
        .manage(home::HomeState::default())
        .manage(headphones::HeadphonesState::default())
        .manage(overlay::OverlayState::default())
        .manage(std::sync::Arc::new(network::NetworkState::default()))
        .setup(|app| {
            open_main_window(app)?;
            app.manage(journal::Journal::open_for(app.handle()));
            app.manage(timeline::Timeline::open_for(app.handle()));
            privacy::start(app.handle().clone());
            wifi::start_history(app.handle().clone());
            watcher::start(app.handle().clone());
            // "Who is holding this?" in Explorer's menu, and a question asked from it at this start.
            locks::register_menu(app.state::<watcher::WatcherState>().settings.lock().unwrap().lang != "en");
            locks::asked(app.handle(), &admin::start_args());
            security::nerve::start();
            if security::watchdog::on(&app.state::<journal::Journal>()) {
                if let Ok(dir) = app.path().app_local_data_dir() {
                    security::watchdog::spawn(&dir);
                }
            }
            security::guard::start(app.handle().clone());
            security::netwatch::start(app.handle().clone());
            security::ransom::start(app.handle().clone());
            security::usb::start(app.handle().clone());
            security::persist::start(app.handle().clone());
            updates::start_auto(app.handle().clone());
            watcher::tray(app)?;
            // Started with Windows: straight to the tray, no window.
            if admin::background() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            // Whatever has sat in quarantine for its full week is deleted for good.
            let handle = app.handle().clone();
            std::thread::spawn(move || leftovers::purge_expired(&handle.state::<journal::Journal>()));
            metrics::spawn(app.handle().clone());
            monitor::spawn(app.handle().clone(), &app.state::<monitor::MonitorState>());
            overlay::start(app);
            widgets::start(app.handle());
            history::start(app.handle().clone());
            timeline::start(app.handle().clone());
            gamemode::start(app.handle().clone());
            companion::start(app.handle());
            companion::hub::start(app.handle());
            home::start(app.handle());
            games::start(app.handle().clone());
            // Last: the jobs above are on it now.
            scheduler::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            metrics::system_info,
            system::app_status,
            system::relaunch_elevated,
            admin::admin_status,
            admin::admin_always_set,
            timeline::timeline_readings,
            timeline::timeline_events,
            timeline::timeline_stats,
            timeline::timeline_module,
            timeline::timeline_runs,
            timeline::timeline_deep,
            timeline::timeline_code,
            timeline::timeline_parts,
            timeline::timeline_present,
            timeline::timeline_snapshots,
            timeline::timeline_snapshot_make,
            timeline::timeline_snapshot_get,
            timeline::timeline_snapshot_delete,
            timeline::timeline_pause,
            timeline::timeline_erase,
            headphones::headphones_list,
            headphones::headphones_now,
            headphones::headphones_switch,
            overlay::overlay_settings,
            widgets::widgets_get,
            widgets::widgets_set,
            widgets::widgets_screens,
            widgets::widgets_moved,
            widgets::widgets_edit,
            widgets::widgets_open,
            widgets::widgets_wallpaper,
            widgets::widgets_tick,
            overlay::overlay_save,
            overlay::overlay_interactive,
            overlay::overlay_test,
            overlay::overlay_open_main,
            overlay::overlay_moved,
            overlay::overlay_preset,
            modules::modules_list,
            modules::module_set,
            modules::module_install,
            modules::module_remove,
            modules::modules_addons,
            feedback::feedback_available,
            feedback::feedback_files,
            feedback::feedback_send,
            history::health_history,
            updates::updates_blockers,
            updates::updates_close_and_retry,
            security::pwned::password_check,
            wifi::share::wifi_share,
            restore::restore_status,
            restore::restore_auto,
            restore::restore_create,
            restore::restore_before,
            restore::restore_open_settings,
            gamemode::gamemode_status,
            games::games_sessions,
            boot::boot_history,
            timeline::timeline_game_profiles,
            space::space_advice,
            space::space_trash,
            space::space_uninstall_steam,
            space::space_show,
            gamemode::gamemode_set,
            cleanup::cleanup_scan,
            cleanup::cleanup_cancel,
            cleanup::cleanup_run,
            journal::journal_list,
            disk::disk_drives,
            disk::disk_index,
            disk::disk_cancel,
            disk::disk_open,
            disk::disk_indexed,
            disk::disk_folder,
            disk::disk_largest,
            disk::disk_rings,
            disk::disk_search,
            disk::disk_duplicates,
            disk::disk_trash,
            leftovers::leftovers_scan,
            leftovers::leftovers_cancel,
            leftovers::leftovers_quarantine,
            leftovers::quarantine_list,
            leftovers::quarantine_act,
            startup::startup_list,
            startup::startup_set,
            startup::startup_remove,
            startup::startup_revert,
            monitor::monitor_status,
            monitor::power_status,
            eye::eye_context,
            eye::eye_find,
            eye::eye_open,
            eye::eye_list,
            eye::eye_mkdirs,
            eye::eye_desktop_plan,
            eye::eye_desktop_apply,
            eye::eye_run,
            eye::eye_undo,
            eye::eye_ai_status,
            eye::eye_ai_key,
            eye::eye_ai_models,
            eye::eye_ai_chat,
            eye::eye_local_status,
            eye::eye_local_install,
            eye::eye_local_start,
            eye::eye_local_remove,
            eye::eye_local_choose,
            eye::eye_local_stop,
            eye::eye_memory,
            eye::eye_remember,
            eye::eye_forget,
            monitor::monitor_history,
            monitor::health_quick,
            monitor::stability_run,
            monitor::stability_cancel,
            monitor::cooling_history,
            monitor::gpu_adapters,
            monitor::slowdown_check,
            processes::processes_list,
            network::network_snapshot,
            network::network_check,
            errlog::log_error,
            report::report_write,
            privacy::privacy_usage,
            router::router_find,
            router::router_connect,
            router::router_read,
            router::router_disconnect,
            router::router_apply,
            router::router_log,
            companion::companion_start,
            companion::companion_state,
            companion::companion_apk,
            companion::companion_download,
            companion::companion_check,
            companion::companion_firewall_allow,
            companion::companion_stop,
            companion::companion_forget_phone,
            companion::companion_invite,
            companion::companion_set_role,
            companion::companion_people,
            companion::companion_message,
            home::home_view,
            home::home_scan,
            home::home_set,
            home::home_ask,
            home::home_message,
            home::home_trust,
            home::home_set_role,
            watcher::watcher_settings,
            watcher::watcher_kinds,
            watcher::watcher_save,
            watcher::watcher_alerts,
            watcher::watcher_read_all,
            watcher::watcher_test,
            watcher::watcher_autostart,
            router::router_debug_hook,
            wifi::wifi_snapshot,
            wifi::wifi_link,
            wifi::wifi_quality,
            wifi::history::wifi_history,
            updates::updates_list,
            updates::updates_install,
            updates::updates_cancel,
            updates::updates_auto,
            updates::updates_auto_set,
            updates::updates_permit,
            report::report_read,
            errlog::open_log_folder,
            processes::process_details,
            processes::process_icons,
            processes::process_end,
            security::security_scan,
            security::security_reputation,
            security::security_act,
            security::guard::security_guard,
            security::guard::security_guard_auto,
            security::guard::security_guard_release,
            security::guard::security_guard_undo,
            security::guard::security_guard_status,
            security::watchdog::security_watchdog,
            security::watchdog::security_watchdog_set,
            security::watchdog::watchdog_stand_down,
            security::guard::security_guard_block,
            security::security_live,
            security::usb::security_usb,
            security::netwatch::security_net,
            events::events_list,
            effects::effects_list,
            pcmap::pcmap_programs,
            pcmap::pcmap_uninstall,
            scheduler::scheduler_status,
            settings::settings_all,
            settings::settings_set,
            settings::shield_pauses,
            eye::core::eye_think,
            eye::core::eye_job,
            eye::core::eye_jobs,
            eye::core::eye_do,
            locks::locks_who,
            locks::locks_close,
            locks::locks_pending,
            eye::core::eye_skill,
            eye::report::eye_report,
            settings::shield_pause,
        ])
        // Closing the window keeps DelphEye watching from the tray, unless the user turned that off.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(on) = event {
                if window.label() == "main" {
                    overlay::host_focus(window.app_handle(), *on);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && window.app_handle().state::<watcher::WatcherState>().settings.lock().unwrap().tray_on_close {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // The home's centre hears that this PC is going off (shut down, or DelphEye closed).
                companion::hub::tell_power(app, "off");
                if let Ok(dir) = app.path().app_local_data_dir() {
                    security::watchdog::clean_exit(&dir);
                }
                security::etw::stop();
                // The local model's server lives only as long as DelphEye.
                eye::local::stop();
                timeline::close(app);
                games::close(app);
            }
        });
}
