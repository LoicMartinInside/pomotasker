import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { X } from 'lucide-react';
import { suggestedForDay, taskLabel } from '../state';
import { AppState, Task, TaskStatus } from '../types';
import { formatDuration } from '../utils/time';

/** Choix des tâches du jour parmi les tâches non terminées. */
export function DayPlanner(props: { state: AppState; today: string; onConfirm: (taskIds: string[]) => void; onClose: () => void }) {
  const { state, today, onClose } = props;
  const [selected, setSelected] = useState(() => new Set(suggestedForDay(state, today)));
  const open = state.tasks.filter((t) => !t.archived && t.status !== TaskStatus.DONE);
  const chosen = open.filter((t) => selected.has(t.id));
  const pomodoros = chosen.reduce((sum, t) => sum + Math.max(1, t.estimated - t.completed_cycles), 0);
  const { dailyGoal, workDuration } = state.settings;
  const overGoal = dailyGoal > 0 && pomodoros > dailyGoal;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const isDue = (t: Task) => !!t.dueDate && t.dueDate <= today;
  const isCarried = (t: Task) => !!t.plannedFor && t.plannedFor < today;
  const sections: [string, Task[]][] = [
    ['Échéance dépassée ou du jour', open.filter(isDue)],
    ['Prévues un jour précédent', open.filter((t) => !isDue(t) && isCarried(t))],
    ['À faire', open.filter((t) => !isDue(t) && !isCarried(t))],
  ];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="day-planner-title"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-3xl max-w-lg w-full max-h-full flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-6 pt-6 pb-4">
          <h2 id="day-planner-title" className="text-lg font-bold">
            Planifier ma journée
          </h2>
          <button autoFocus onClick={onClose} className="p-1.5 text-zinc-500 hover:text-zinc-200" title="Fermer (Échap)" aria-label="Fermer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 space-y-5">
          {open.length === 0 && <p className="text-sm text-zinc-500">Aucune tâche à faire.</p>}
          {sections.map(
            ([title, tasks]) =>
              tasks.length > 0 && (
                <fieldset key={title}>
                  <legend className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-2">{title}</legend>
                  {tasks.map((t) => (
                    <label key={t.id} className="flex items-center gap-3 px-2 py-2 rounded-xl hover:bg-zinc-800/60 cursor-pointer text-sm">
                      <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} className="w-4 h-4 accent-emerald-500" />
                      <span className="flex-grow min-w-0 truncate text-zinc-200" title={taskLabel(t)}>
                        {taskLabel(t)}
                      </span>
                      {t.dueDate && (
                        <span className={`text-[10px] whitespace-nowrap ${t.dueDate < today ? 'text-red-400' : 'text-zinc-500'}`}>
                          {t.dueDate.split('-').reverse().slice(0, 2).join('/')}
                        </span>
                      )}
                      <span className="text-[10px] font-bold text-zinc-500 whitespace-nowrap" title="Pomodoros faits / estimés">
                        {t.completed_cycles} / {t.estimated}
                      </span>
                    </label>
                  ))}
                </fieldset>
              ),
          )}
        </div>

        <div className="p-6 space-y-3">
          <p className={`text-xs ${overGoal ? 'text-amber-400' : 'text-zinc-400'}`}>
            {chosen.length} tâche(s) · {pomodoros} Pomodoro(s) restant(s), soit {formatDuration(pomodoros * workDuration * 60)} de focus
            {overGoal && ` — au-delà de votre objectif de ${dailyGoal}`}
          </p>
          <button
            onClick={() => props.onConfirm(chosen.map((t) => t.id))}
            disabled={chosen.length === 0}
            className="w-full bg-emerald-500 text-black font-bold py-3 rounded-2xl hover:bg-emerald-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Valider ma journée
          </button>
        </div>
      </div>
    </motion.div>
  );
}
