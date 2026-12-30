import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2 } from 'lucide-react';

export function CompletionPrompt(props: {
  taskTitle: string;
  secondsLeft: number;
  breakLabel: string;
  /** Récapitulatif des générations IA, vide s'il n'y en a pas. */
  generations: string;
  onDone: () => void;
  onNotYet: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <motion.div
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        className="bg-zinc-900 border border-zinc-800 p-8 rounded-3xl max-w-sm w-full shadow-2xl text-center"
      >
        <div className="w-16 h-16 bg-emerald-500/10 text-emerald-500 rounded-full flex items-center justify-center mx-auto mb-6">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold mb-2">Session terminée !</h2>
        <p className="text-zinc-400 text-sm mb-8">
          Avez-vous terminé la tâche <span className="text-zinc-200 font-medium">« {props.taskTitle} »</span> ?
        </p>
        {props.generations && <p className="text-violet-500 text-xs font-medium -mt-4 mb-8">Générations IA : {props.generations}</p>}
        <div className="flex flex-col gap-3">
          <button
            autoFocus
            onClick={props.onDone}
            className="w-full bg-emerald-500 text-black font-bold py-3 rounded-2xl hover:bg-emerald-400 transition-all active:scale-95"
          >
            Oui, c'est terminé
          </button>
          <button
            onClick={props.onNotYet}
            className="w-full bg-zinc-800 text-zinc-300 font-bold py-3 rounded-2xl hover:bg-zinc-700 transition-all active:scale-95"
          >
            Non, pas encore ({props.breakLabel} dans {props.secondsLeft} s)
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

export interface ToastData {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'info' | 'error';
}

export function Toast({ toast, onClose }: { toast: ToastData | null; onClose: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onClose, toast.tone === 'error' ? 8000 : 6000);
    return () => clearTimeout(t);
  }, [toast, onClose]);

  return (
    <AnimatePresence>
      {toast && (
        <motion.div
          key={toast.id}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-4 px-5 py-3 rounded-2xl border shadow-2xl text-sm ${
            toast.tone === 'error' ? 'bg-red-950 border-red-800 text-red-200' : 'bg-zinc-900 border-zinc-700 text-zinc-200'
          }`}
          role="status"
        >
          <span>{toast.message}</span>
          {toast.actionLabel && (
            <button
              onClick={() => {
                toast.onAction?.();
                onClose();
              }}
              className="font-bold text-emerald-400 hover:text-emerald-300"
            >
              {toast.actionLabel}
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
