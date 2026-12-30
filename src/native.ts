import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';

/** Seul point de contact avec Rust (voir src-tauri/src/commands.rs). */
export const native = {
  loadState: () => invoke<string | null>('load_state'),
  saveState: (json: string) => invoke<void>('save_state', { json }),
  backupNow: () => invoke<void>('backup_now'),
  /** Sessions Claude Code connues (voir hooks/claude_code.py). */
  aiSessions: () => invoke<unknown[]>('ai_sessions'),
  /** false si l'utilisateur annule. */
  exportFile: (filename: string, content: string) => invoke<boolean>('export_file', { filename, content }),
  confirm: (message: string, okLabel: string) => invoke<boolean>('confirm_dialog', { message, okLabel }),
  openTicket: (url: string) => invoke<void>('open_ticket', { url }),
  openDataDir: () => invoke<void>('open_data_dir'),
  notify: (title: string, body: string) => invoke<void>('notify', { title, body }),
  setClockActive: (active: boolean) => invoke<void>('set_clock_active', { active }),
  setCloseToTray: (enabled: boolean) => invoke<void>('set_close_to_tray', { enabled }),
  setTrayStatus: (status: string) => invoke<void>('set_tray_status', { status }),
  /** Remplace les raccourcis système [combinaison, commande]. Renvoie ceux qui n'ont pas pu être enregistrés. */
  setGlobalShortcuts: (bindings: [string, string][]) => invoke<string[]>('set_global_shortcuts', { bindings }),
  getAutostart: () => invoke<boolean>('get_autostart'),
  setAutostart: (enabled: boolean) => invoke<void>('set_autostart', { enabled }),
  toggleMini: (forceOpen = false) => invoke<void>('toggle_mini', { forceOpen }),
  cancelQuit: () => invoke<void>('cancel_quit'),
  finishQuit: () => invoke<void>('finish_quit'),
};

export const logError = (context: string) => (e: unknown) => console.error(context, e);

/** Abonnement compatible avec le nettoyage synchrone de useEffect. */
export function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  const pending = listen<T>(event, (e) => handler(e.payload));
  pending.catch(logError(`Abonnement ${event} impossible`));
  return () => void pending.then((unlisten) => unlisten()).catch(() => {});
}

// --- Dialogue avec la mini-fenêtre -------------------------------------------
// La fenêtre principale détient l'état ; la mini-fenêtre l'affiche et renvoie des actions.

export type MiniAction = { type: 'ready' | 'toggle' | 'next' | 'skip' | 'meeting' | 'messages' | 'messages-continue' | 'messages-stop-asked' } | { type: 'label'; label: string };

export const sendToMini = (snapshot: unknown) => emitTo('mini', 'mini:snapshot', snapshot);
export const sendToMain = (action: MiniAction) => emitTo('main', 'mini:action', action);
