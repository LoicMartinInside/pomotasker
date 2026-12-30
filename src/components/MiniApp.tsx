import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { logError, MiniAction, native, sendToMain, subscribe } from '../native';
import { TimerCard, TimerView } from './TimerCard';

export interface MiniSnapshot {
  view: TimerView;
  theme: 'dark' | 'light';
}

/** Contenu de la mini-fenêtre toujours visible. */
export function MiniApp() {
  const [snapshot, setSnapshot] = useState<MiniSnapshot | null>(null);
  // Libellé saisi ici, conservé localement pour que l'aller-retour ne déplace pas le curseur.
  const [label, setLabel] = useState<string | null>(null);
  const activity = snapshot && snapshot.view.meetingElapsed !== null ? snapshot.view.meetingKind : null;

  const send = (action: MiniAction) => void sendToMain(action).catch(logError('Action de la mini-fenêtre perdue'));

  useEffect(() => {
    const unsubscribe = subscribe<MiniSnapshot>('mini:snapshot', (s) => {
      document.documentElement.dataset.theme = s.theme;
      setSnapshot(s);
    });
    // Redemandé jusqu'à la première réponse : l'abonnement est asynchrone.
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (snapshot) return;
    const ask = () => send({ type: 'ready' });
    ask();
    const id = setInterval(ask, 300);
    return () => clearInterval(id);
  }, [snapshot]);
  useEffect(() => setLabel(null), [activity]);

  return (
    <div className="h-screen bg-zinc-950 text-zinc-100 font-sans p-3 overflow-hidden select-none">
      <div data-tauri-drag-region className="flex justify-between items-center mb-2 cursor-move">
        <span data-tauri-drag-region className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">
          PomoTasker
        </span>
        <button
          onClick={() => void native.toggleMini().catch(logError('Fermeture impossible'))}
          className="p-1 rounded-lg text-zinc-500 hover:text-zinc-50 hover:bg-zinc-800"
          title="Fermer la mini-fenêtre"
          aria-label="Fermer la mini-fenêtre"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      {snapshot && (
        <TimerCard
          {...snapshot.view}
          meetingLabel={label ?? snapshot.view.meetingLabel}
          compact
          onToggle={() => send({ type: 'toggle' })}
          onReset={() => {}}
          onNext={() => send({ type: 'next' })}
          onSkip={() => send({ type: 'skip' })}
          onMeeting={() => send({ type: 'meeting' })}
          onMessages={() => send({ type: 'messages' })}
          onMessagesContinue={() => send({ type: 'messages-continue' })}
          onMessagesStopAsked={() => send({ type: 'messages-stop-asked' })}
          onMeetingLabel={(value) => {
            setLabel(value);
            send({ type: 'label', label: value });
          }}
        />
      )}
    </div>
  );
}
