mod ai_sessions;
mod commands;
mod storage;
mod tray;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::ShortcutState;
use tauri_plugin_notification::NotificationExt;

use storage::Storage;

/// Événements envoyés à la fenêtre principale.
const EVENT_TICK: &str = "app:tick";
const EVENT_AI_SESSIONS: &str = "app:ai-sessions";
const EVENT_COMMAND: &str = "app:command";
const EVENT_FLUSH: &str = "app:flush";

#[derive(Default)]
struct Runtime {
    /// Vrai quand un minuteur, une réunion ou une question est en cours.
    clock_active: AtomicBool,
    close_to_tray: AtomicBool,
    tray_hint_shown: AtomicBool,
    quitting: AtomicBool,
}

pub fn run() {
    tauri::Builder::default()
        // Doit être enregistré en premier : un second lancement réaffiche la fenêtre existante.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(command) = app.state::<commands::Shortcuts>().command(shortcut)
                        {
                            send_command(app, &command);
                        }
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Runtime::default())
        .manage(commands::Shortcuts::default())
        .invoke_handler(tauri::generate_handler![
            commands::load_state,
            commands::save_state,
            commands::backup_now,
            commands::ai_sessions,
            commands::export_file,
            commands::confirm_dialog,
            commands::open_ticket,
            commands::open_data_dir,
            commands::notify,
            commands::set_clock_active,
            commands::set_close_to_tray,
            commands::set_tray_status,
            commands::set_global_shortcuts,
            commands::get_autostart,
            commands::set_autostart,
            commands::toggle_mini,
            commands::cancel_quit,
            commands::finish_quit,
        ])
        .setup(|app| {
            app.manage(Storage::new(data_dir(app.handle())?));
            tray::create(app.handle())?;
            start_clock(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle();
                let runtime = app.state::<Runtime>();
                if runtime.close_to_tray.load(Ordering::Relaxed) {
                    let _ = window.hide();
                    if !runtime.tray_hint_shown.swap(true, Ordering::Relaxed) {
                        send_notification(
                            app,
                            "PomoTasker reste actif",
                            "Retrouvez-le dans la zone de notification.",
                        );
                    }
                } else {
                    request_quit(app);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("démarrage de PomoTasker impossible");
}

/// Les versions de développement utilisent un sous-dossier pour ne pas toucher aux vraies données.
/// `POMOTASKER_DATA_DIR` permet de choisir un autre emplacement.
fn data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    if let Some(dir) = std::env::var_os("POMOTASKER_DATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let dir = app.path().app_data_dir()?;
    Ok(if cfg!(debug_assertions) {
        dir.join("dev")
    } else {
        dir
    })
}

/// Horloge native : les minuteries JavaScript sont ralenties quand la fenêtre est masquée.
/// L'interface compare l'heure système à la fin prévue, donc une mise en veille est sans effet.
fn start_clock(app: AppHandle) {
    std::thread::spawn(move || {
        let mut known = Vec::new();
        for second in 1u64.. {
            std::thread::sleep(Duration::from_secs(1));
            // Au repos, un signal toutes les 30 s suffit au rappel de planification.
            if app.state::<Runtime>().clock_active.load(Ordering::Relaxed) || second % 30 == 0 {
                let _ = app.emit_to("main", EVENT_TICK, ());
            }
            let sessions = ai_sessions::read(app.state::<Storage>().dir());
            if sessions != known {
                let _ = app.emit_to("main", EVENT_AI_SESSIONS, &sessions);
                known = sessions;
            }
        }
    });
}

fn send_command(app: &AppHandle, command: &str) {
    let _ = app.emit_to("main", EVENT_COMMAND, command);
}

fn send_notification(app: &AppHandle, title: &str, body: &str) {
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        eprintln!("Notification impossible : {e}");
    }
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Demande à l'interface d'enregistrer puis de rappeler `finish_quit`.
/// Si elle ne répond pas (écran d'erreur, page bloquée), on quitte quand même.
fn request_quit(app: &AppHandle) {
    if app
        .state::<Runtime>()
        .quitting
        .swap(true, Ordering::Relaxed)
    {
        return;
    }
    let _ = app.emit_to("main", EVENT_FLUSH, ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        if app.state::<Runtime>().quitting.load(Ordering::Relaxed) {
            app.exit(0);
        }
    });
}
