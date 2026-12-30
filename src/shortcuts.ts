/** Raccourcis clavier : définitions, lecture des touches et règles de validité. */

export const SHORTCUT_ACTIONS = [
  { id: 'toggle-timer', label: 'Démarrer / mettre en pause', short: 'démarrer/pause', global: true },
  { id: 'start-focus', label: 'Lancer un focus', short: 'focus', global: true },
  { id: 'next-task', label: 'Terminer et passer à la suivante', short: 'terminer et passer à la suivante', global: true },
  { id: 'delegate-task', label: "Confier à l'IA et passer à la suivante", short: "confier à l'IA et passer à la suivante", global: true },
  { id: 'toggle-generation', label: 'Génération IA : lancer, puis à relire', short: 'génération IA', global: false },
  { id: 'toggle-meeting', label: 'Entrer / sortir de réunion', short: 'réunion', global: true },
  { id: 'toggle-messages', label: 'Ouvrir / quitter la messagerie', short: 'messagerie', global: true },
  { id: 'skip-phase', label: 'Passer à la phase suivante', short: 'passer', global: false },
  { id: 'new-task', label: 'Nouvelle tâche', short: 'nouvelle tâche', global: false },
  { id: 'toggle-compact', label: 'Mode compact', short: 'mode compact', global: false },
] as const;

export type ShortcutId = (typeof SHORTCUT_ACTIONS)[number]['id'];
/** local : dans la fenêtre ; global : partout dans le système. */
export type ShortcutScope = 'local' | 'global';
/** Combinaisons au format « Ctrl+Alt+P », compris par Rust ; null = aucun raccourci. */
export type Shortcuts = Record<ShortcutId, Record<ShortcutScope, string | null>>;

export const DEFAULT_SHORTCUTS: Shortcuts = {
  'toggle-timer': { local: 'Space', global: 'Ctrl+Alt+P' },
  'start-focus': { local: 'F', global: 'Ctrl+Alt+F' },
  'next-task': { local: 'J', global: 'Ctrl+Alt+J' },
  'delegate-task': { local: 'D', global: 'Ctrl+Alt+D' },
  'toggle-generation': { local: 'G', global: null },
  'toggle-meeting': { local: 'R', global: 'Ctrl+Alt+R' },
  'toggle-messages': { local: 'M', global: 'Ctrl+Alt+M' },
  'skip-phase': { local: 'S', global: null },
  'new-task': { local: 'N', global: null },
  'toggle-compact': { local: 'C', global: null },
};

const KEY_LABELS: Record<string, string> = {
  Space: 'Espace',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Insert: 'Inser',
  Delete: 'Suppr',
  Home: 'Origine',
  End: 'Fin',
  PageUp: 'Page préc.',
  PageDown: 'Page suiv.',
  Shift: 'Maj',
  Super: 'Win',
};
const COMBO_RE =
  /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Super\+)?([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Arrow(Up|Down|Left|Right)|Insert|Delete|Home|End|PageUp|PageDown)$/;

type KeyPress = Pick<KeyboardEvent, 'key' | 'keyCode' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

/** Combinaison correspondant à la frappe, ou null (touche de modification seule, touche non gérée). */
export function comboFromEvent(e: KeyPress): string | null {
  // keyCode suit la disposition du clavier et ignore les modificateurs : sur un clavier français,
  // Ctrl+Alt+E donne « € » et la touche 1 donne « & » dans e.key.
  const alphanumeric = (e.keyCode >= 65 && e.keyCode <= 90) || (e.keyCode >= 48 && e.keyCode <= 57);
  const key = alphanumeric ? String.fromCharCode(e.keyCode) : e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const combo = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+');
  return COMBO_RE.test(combo) ? combo : null;
}

export function formatCombo(combo: string): string {
  return combo
    .split('+')
    .map((k) => KEY_LABELS[k] ?? k)
    .join(' + ');
}

/** Infobulle avec le raccourci de la fenêtre, ex. « Pause (Espace) ». */
export function withShortcut(text: string, shortcuts: Shortcuts, id: ShortcutId): string {
  const combo = shortcuts[id].local;
  return combo ? `${text} (${formatCombo(combo)})` : text;
}

/** Raison de refuser une combinaison, ou null si elle convient. */
export function shortcutError(shortcuts: Shortcuts, id: ShortcutId, scope: ShortcutScope, combo: string): string | null {
  if (scope === 'global') {
    // Un raccourci système est retiré à toutes les applications : Ctrl+C seul priverait de la copie.
    const modifiers = combo.split('+').length - 1;
    const functionKey = /(^|\+)F\d+$/.test(combo);
    if (!functionKey && (modifiers < 2 || !/Ctrl|Alt|Super/.test(combo))) {
      return 'Partout : utilisez au moins deux touches parmi Ctrl, Alt, Maj et Win, ou une touche F1 à F24.';
    }
  }
  for (const action of SHORTCUT_ACTIONS) {
    for (const other of ['local', 'global'] as const) {
      if ((action.id !== id || other !== scope) && shortcuts[action.id][other] === combo) {
        return `${formatCombo(combo)} sert déjà à « ${action.label} ».`;
      }
    }
  }
  return null;
}

/** Sur un clavier français sous Windows, Ctrl+Alt équivaut à AltGr. */
export function shortcutWarning(scope: ShortcutScope, combo: string): string | null {
  return scope === 'global' && /^Ctrl\+Alt\+[E0-9]$/.test(combo)
    ? `Attention : ${formatCombo(combo)} équivaut à AltGr + ${combo.at(-1)} sous Windows. Le caractère correspondant (€, @, #…) ne pourra plus être saisi.`
    : null;
}

/** Raccourcis système à enregistrer, sous la forme [combinaison, commande]. */
export function globalBindings(shortcuts: Shortcuts): [string, ShortcutId][] {
  return SHORTCUT_ACTIONS.flatMap(({ id, global }): [string, ShortcutId][] => {
    const combo = shortcuts[id].global;
    return global && combo ? [[combo, id]] : [];
  });
}

/** Valide des raccourcis enregistrés ; une valeur absente ou incorrecte reprend celle d'origine, si elle est libre. */
export function migrateShortcuts(raw: unknown): Shortcuts {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const result = Object.fromEntries(SHORTCUT_ACTIONS.map(({ id }) => [id, { local: null, global: null }])) as unknown as Shortcuts;
  const missing: [ShortcutId, ShortcutScope][] = [];
  const free = (id: ShortcutId, scope: ShortcutScope, combo: string) => shortcutError(result, id, scope, combo) === null;
  for (const { id, global } of SHORTCUT_ACTIONS) {
    for (const scope of global ? (['local', 'global'] as const) : (['local'] as const)) {
      const value = source[id]?.[scope];
      if (value === null) continue;
      if (typeof value === 'string' && COMBO_RE.test(value) && free(id, scope, value)) result[id][scope] = value;
      else missing.push([id, scope]);
    }
  }
  for (const [id, scope] of missing) {
    const combo = DEFAULT_SHORTCUTS[id][scope];
    if (combo && free(id, scope, combo)) result[id][scope] = combo;
  }
  return result;
}
