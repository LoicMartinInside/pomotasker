//! Commandes appelées par l'interface. Celles qui bloquent (fichiers, dialogues) ou qui créent
//! une fenêtre sont asynchrones : sur le fil principal, elles figeraient l'application.

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use tauri_plugin_opener::OpenerExt;

use crate::storage::Storage;
use crate::{ai_sessions, tray, Runtime};

/// Raccourcis système et commandes envoyées à l'interface (traitées dans App.tsx).
const SHORTCUTS: [(&str, &str); 5] = [
    ("Ctrl+Alt+P", "toggle-timer"),
    ("Ctrl+Alt+F", "start-focus"),
    ("Ctrl+Alt+J", "next-task"),
    ("Ctrl+Alt+D", "delegate-task"),
    ("Ctrl+Alt+R", "toggle-meeting"),
];

type CmdResult<T = ()> = Result<T, String>;

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// --- Données ---

#[tauri::command(async)]
pub fn load_state(storage: State<Storage>) -> CmdResult<Option<String>> {
    storage.load()
}

#[tauri::command(async)]
pub fn save_state(storage: State<Storage>, json: String) -> CmdResult {
    storage.save(&json)
}

#[tauri::command(async)]
pub fn backup_now(storage: State<Storage>) -> CmdResult {
    storage.backup_now()
}

/// Sessions Claude Code connues ; les changements suivants arrivent par l'événement `app:ai-sessions`.
#[tauri::command(async)]
pub fn ai_sessions(storage: State<Storage>) -> Vec<serde_json::Value> {
    ai_sessions::read(storage.dir())
}

/// Renvoie `false` si l'utilisateur annule.
#[tauri::command(async)]
pub fn export_file(app: AppHandle, filename: String, content: String) -> CmdResult<bool> {
    let extension = filename.rsplit('.').next().unwrap_or("txt").to_string();
    let Some(target) = app
        .dialog()
        .file()
        .set_file_name(&filename)
        .add_filter(extension.to_uppercase(), &[&extension])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = target.into_path().map_err(text)?;
    std::fs::write(path, content).map_err(text)?;
    Ok(true)
}

#[tauri::command(async)]
pub fn open_data_dir(app: AppHandle, storage: State<Storage>) -> CmdResult {
    std::fs::create_dir_all(storage.dir()).map_err(text)?;
    app.opener()
        .open_path(storage.dir().to_string_lossy(), None::<&str>)
        .map_err(text)
}

// --- Système ---

#[tauri::command(async)]
pub fn confirm_dialog(app: AppHandle, message: String, ok_label: String) -> bool {
    app.dialog()
        .message(message)
        .title("PomoTasker")
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok_label,
            "Annuler".into(),
        ))
        .blocking_show()
}

/// Seuls les liens web sont ouverts : l'URL vient d'un modèle saisi ou importé.
#[tauri::command(async)]
pub fn open_ticket(app: AppHandle, url: String) -> CmdResult {
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("https://") && !lower.starts_with("http://") {
        return Err("Lien non autorisé".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(text)
}

#[tauri::command(async)]
pub fn notify(app: AppHandle, title: String, body: String) {
    crate::send_notification(&app, &title, &body);
}

#[tauri::command]
pub fn set_clock_active(runtime: State<Runtime>, active: bool) {
    runtime.clock_active.store(active, Ordering::Relaxed);
}

#[tauri::command]
pub fn set_close_to_tray(runtime: State<Runtime>, enabled: bool) {
    runtime.close_to_tray.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
pub fn set_tray_status(app: AppHandle, status: String) -> CmdResult {
    if let Some(window) = app.get_webview_window("main") {
        window.set_title(&status).map_err(text)?;
    }
    match app.tray_by_id(tray::TRAY_ID) {
        Some(tray) => tray.set_tooltip(Some(status)).map_err(text),
        None => Ok(()),
    }
}

/// Renvoie les raccourcis indisponibles ; échoue seulement si aucun n'a pu être enregistré.
#[tauri::command(async)]
pub fn set_global_shortcuts(app: AppHandle, enabled: bool) -> CmdResult<Vec<&'static str>> {
    let shortcuts = app.global_shortcut();
    let mut unavailable = Vec::new();
    for (keys, _) in SHORTCUTS {
        match (enabled, shortcuts.is_registered(keys)) {
            (true, false) => {
                if let Err(e) = shortcuts.register(keys) {
                    eprintln!("Raccourci {keys} indisponible : {e}");
                    unavailable.push(keys);
                }
            }
            (false, true) => shortcuts.unregister(keys).map_err(text)?,
            _ => {}
        }
    }
    if unavailable.len() == SHORTCUTS.len() {
        return Err("aucun raccourci système disponible".into());
    }
    Ok(unavailable)
}

pub fn shortcut_command(pressed: &Shortcut) -> Option<&'static str> {
    SHORTCUTS
        .iter()
        .find(|(keys, _)| keys.parse::<Shortcut>().is_ok_and(|s| s == *pressed))
        .map(|(_, command)| *command)
}

#[tauri::command(async)]
pub fn get_autostart(app: AppHandle) -> CmdResult<bool> {
    app.autolaunch().is_enabled().map_err(text)
}

#[tauri::command(async)]
pub fn set_autostart(app: AppHandle, enabled: bool) -> CmdResult {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    }
    .map_err(text)
}

// --- Fenêtres ---

/// Ouvre la mini-fenêtre, ou la ferme si elle est ouverte (`force_open` empêche la fermeture).
#[tauri::command]
pub async fn toggle_mini(app: AppHandle, force_open: bool) -> CmdResult {
    if let Some(mini) = app.get_webview_window("mini") {
        return if force_open {
            Ok(())
        } else {
            mini.close().map_err(text)
        };
    }
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("index.html#mini".into()))
        .title("PomoTasker – mini")
        .inner_size(340.0, 316.0)
        .resizable(false)
        .maximizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map(|_| ())
        .map_err(text)
}

/// L'enregistrement final a échoué : l'interface demande quoi faire, on annule la fermeture forcée.
#[tauri::command]
pub fn cancel_quit(app: AppHandle, runtime: State<Runtime>) {
    runtime.quitting.store(false, Ordering::Relaxed);
    crate::show_main(&app);
}

/// Dernière étape de la fermeture, une fois les données enregistrées.
#[tauri::command]
pub fn finish_quit(app: AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chaque_raccourci_declenche_sa_commande() {
        for (keys, command) in SHORTCUTS {
            assert_eq!(shortcut_command(&keys.parse().unwrap()), Some(command));
        }
        assert_eq!(shortcut_command(&"Ctrl+Alt+K".parse().unwrap()), None);
    }
}
