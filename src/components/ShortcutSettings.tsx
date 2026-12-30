import { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import {
  comboFromEvent,
  DEFAULT_SHORTCUTS,
  formatCombo,
  SHORTCUT_ACTIONS,
  shortcutError,
  ShortcutId,
  Shortcuts,
  ShortcutScope,
  shortcutWarning,
} from '../shortcuts';

interface Props {
  shortcuts: Shortcuts;
  onChange: (shortcuts: Shortcuts) => void;
  /** Vrai pendant la saisie : les raccourcis système doivent être suspendus pour pouvoir être tapés. */
  onCapture: (capturing: boolean) => void;
}

type Target = { id: ShortcutId; scope: ShortcutScope };

export function ShortcutSettings({ shortcuts, onChange, onCapture }: Props) {
  const [target, setTarget] = useState<Target | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const set = ({ id, scope }: Target, combo: string | null) =>
    onChange({ ...shortcuts, [id]: { ...shortcuts[id], [scope]: combo } });

  useEffect(() => {
    if (!target) return;
    onCapture(true);
    return () => onCapture(false);
  }, [target, onCapture]);

  useEffect(() => {
    if (!target) return;
    const cancel = () => setTarget(null);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation(); // la touche ne doit pas déclencher son action actuelle
      if (e.key === 'Escape' || e.key === 'Tab') return cancel();
      if (e.repeat || ['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS'].includes(e.key)) return;
      const combo = comboFromEvent(e);
      const error = combo ? shortcutError(shortcuts, target.id, target.scope, combo) : "Cette touche n'est pas prise en charge.";
      if (error) return setMessage({ text: error, error: true });
      const warning = shortcutWarning(target.scope, combo!);
      setMessage(warning ? { text: warning, error: false } : null);
      set(target, combo);
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('blur', cancel);
    };
  });

  const field = (id: ShortcutId, scope: ShortcutScope, label: string) => {
    const combo = shortcuts[id][scope];
    const capturing = target?.id === id && target.scope === scope;
    const where = scope === 'local' ? 'dans la fenêtre' : 'partout';
    return (
      <div className="flex items-center gap-1">
        <button
          onClick={() => {
            setMessage(null);
            setTarget({ id, scope });
          }}
          className={`flex-grow px-2 py-1.5 rounded-lg border text-xs whitespace-nowrap transition-colors ${
            capturing
              ? 'border-emerald-500 text-emerald-500'
              : `border-zinc-700 bg-zinc-800 hover:border-zinc-500 ${combo ? 'text-zinc-200' : 'text-zinc-500'}`
          }`}
          aria-label={`${label}, ${where} : ${combo ? formatCombo(combo) : 'aucun'}. Modifier`}
        >
          {capturing ? 'Tapez…' : combo ? formatCombo(combo) : 'Aucun'}
        </button>
        <button
          onClick={() => {
            setMessage(null);
            set({ id, scope }, null);
          }}
          className={`p-1 text-zinc-500 hover:text-zinc-200 ${combo ? '' : 'invisible'}`}
          title="Retirer ce raccourci"
          aria-label={`Retirer le raccourci « ${label} », ${where}`}
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_7.5rem_10.5rem] gap-x-3 gap-y-2 items-center text-sm text-zinc-300">
        <span />
        <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Fenêtre</span>
        <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Partout</span>
        {SHORTCUT_ACTIONS.map(({ id, label, global }) => (
          <div key={id} className="contents">
            <span>{label}</span>
            {field(id, 'local', label)}
            {global ? field(id, 'global', label) : <span className="text-xs text-zinc-600 text-center">–</span>}
          </div>
        ))}
      </div>
      {message && (
        <p className={`text-xs ${message.error ? 'text-red-400' : 'text-amber-500'}`} role="alert">
          {message.text}
        </p>
      )}
      <div className="flex items-center justify-between gap-3 text-xs text-zinc-500">
        <span>Cliquez sur un raccourci, puis tapez la nouvelle combinaison. Échap annule.</span>
        <button
          onClick={() => {
            setMessage(null);
            onChange(DEFAULT_SHORTCUTS);
          }}
          className="inline-flex items-center gap-1.5 hover:text-zinc-200 whitespace-nowrap"
        >
          <RotateCcw className="w-3 h-3" /> Raccourcis d'origine
        </button>
      </div>
    </div>
  );
}
