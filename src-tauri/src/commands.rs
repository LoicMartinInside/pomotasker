//! Commandes appelées par l'interface. Celles qui bloquent (fichiers, dialogues) ou qui créent
//! une fenêtre sont asynchrones : sur le fil principal, elles figeraient l'application.

use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use tauri_plugin_opener::OpenerExt;

use crate::storage::Storage;
use crate::{ai_sessions, tray, Runtime};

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

/// Raccourcis système choisis par l'utilisateur et commandes envoyées à l'interface (voir shortcuts.ts).
#[derive(Default)]
pub struct Shortcuts {
    commands: Mutex<Vec<(Shortcut, String)>>,
    /// Un seul changement à la fois. Distinct de `commands`, que lit le fil principal
    /// pendant que l'enregistrement attend ce même fil.
    update: Mutex<()>,
}

impl Shortcuts {
    pub fn command(&self, pressed: &Shortcut) -> Option<String> {
        let commands = self.commands.lock().unwrap_or_else(|e| e.into_inner());
        let found = commands.iter().find(|(shortcut, _)| shortcut == pressed);
        found.map(|(_, command)| command.clone())
    }

    fn replace(&self, commands: Vec<(Shortcut, String)>) {
        *self.commands.lock().unwrap_or_else(|e| e.into_inner()) = commands;
    }
}

/// Remplace tous les raccourcis système. Renvoie ceux qui sont indisponibles ; échoue si aucun
/// n'a pu être enregistré alors que plusieurs étaient demandés (environnement non pris en charge).
#[tauri::command(async)]
pub fn set_global_shortcuts(
    app: AppHandle,
    state: State<Shortcuts>,
    bindings: Vec<(String, String)>,
) -> CmdResult<Vec<String>> {
    let _update = state.update.lock().unwrap_or_else(|e| e.into_inner());
    let shortcuts = app.global_shortcut();
    shortcuts.unregister_all().map_err(text)?;

    let total = bindings.len();
    let mut unavailable = Vec::new();
    let mut registered = Vec::new();
    for (keys, command) in bindings {
        let result = keys
            .parse::<Shortcut>()
            .map_err(text)
            .and_then(|s| shortcuts.register(s).map(|()| s).map_err(text));
        match result {
            Ok(shortcut) => registered.push((shortcut, command)),
            Err(e) => {
                eprintln!("Raccourci {keys} indisponible : {e}");
                unavailable.push(keys);
            }
        }
    }
    state.replace(registered);
    if total > 1 && unavailable.len() == total {
        return Err("aucun raccourci système disponible".into());
    }
    Ok(unavailable)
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
        .inner_size(340.0, 332.0)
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
    fn un_raccourci_declenche_la_commande_choisie() {
        let shortcuts = Shortcuts::default();
        shortcuts.replace(vec![("Ctrl+Alt+P".parse().unwrap(), "toggle-timer".into())]);
        shortcuts.replace(vec![(
            "Ctrl+Shift+F8".parse().unwrap(),
            "toggle-timer".into(),
        )]);
        let command = |keys: &str| shortcuts.command(&keys.parse().unwrap());
        assert_eq!(command("Ctrl+Shift+F8").as_deref(), Some("toggle-timer"));
        assert_eq!(command("Ctrl+Alt+P"), None);
    }

    /// Même liste que COMBO_RE dans shortcuts.ts.
    #[test]
    fn les_touches_proposees_sont_comprises() {
        let named =
            "Space ArrowUp ArrowDown ArrowLeft ArrowRight Insert Delete Home End PageUp PageDown";
        let keys = ('A'..='Z')
            .chain('0'..='9')
            .map(String::from)
            .chain((1..=24).map(|n| format!("F{n}")))
            .chain(named.split(' ').map(String::from));
        for key in keys {
            let combo = format!("Ctrl+Alt+Shift+Super+{key}");
            assert!(combo.parse::<Shortcut>().is_ok(), "{combo}");
        }
    }
}
