import { Bot, Check, Hand, Link2, Play, X } from 'lucide-react';
import { Action, generationCounts, generationSummary, taskLabel } from '../state';
import { AiLink, GenerationState, Task, TaskStatus } from '../types';
import { formatDuration } from '../utils/time';

export const GENERATION_STYLE: Record<GenerationState, { label: string; badge: string }> = {
  running: { label: 'En génération', badge: 'text-zinc-400 border-zinc-700' },
  blocked: { label: 'Bloquée', badge: 'text-amber-500 border-amber-500/40 bg-amber-500/10' },
  review: { label: 'À relire', badge: 'text-violet-500 border-violet-500/40 bg-violet-500/10' },
};

/** Ce qui attend l'utilisateur d'abord. */
const ORDER: GenerationState[] = ['blocked', 'review', 'running'];

/** Bandeau des générations IA, masqué quand il n'y en a pas. */
export function Generations(props: { tasks: Task[]; aiLinks: AiLink[]; now: number; dispatch: (a: Action) => void }) {
  const { tasks, aiLinks, now, dispatch } = props;
  const pending = aiLinks.filter((l) => l.status === 'pending');
  const rows = tasks
    .flatMap((task) => (task.generation ? [{ task, generation: task.generation }] : []))
    .sort(
      (a, b) =>
        ORDER.indexOf(a.generation.state) - ORDER.indexOf(b.generation.state) ||
        a.generation.changedAt.localeCompare(b.generation.changedAt),
    );
  if (rows.length === 0 && pending.length === 0) return null;

  const set = (id: string, state: GenerationState | null) => dispatch({ type: 'GENERATION_SET', id, state, now: Date.now() });
  const button = 'flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors';
  const secondary = `${button} bg-zinc-800 text-zinc-300 hover:bg-zinc-700`;

  const openTasks = tasks.filter((t) => t.status !== TaskStatus.DONE);
  const taskOptions = openTasks.map((t) => (
    <option key={t.id} value={t.id}>
      {taskLabel(t)}
    </option>
  ));
  const link = (sessionId: string, taskId: string | null) => dispatch({ type: 'AI_LINK', sessionId, taskId, now: Date.now() });

  return (
    <section className="-mt-6 mb-12 p-4 bg-zinc-900/30 border border-zinc-800 rounded-2xl" aria-label="Générations IA">
      <h2 className="flex items-center gap-2 mb-3 text-xs text-zinc-500">
        <Bot className="w-4 h-4" />
        <span className="font-bold uppercase tracking-widest">Générations IA</span>
        <span className="ml-auto">{generationSummary(generationCounts(tasks))}</span>
      </h2>
      <ul className="space-y-2">
        {pending.map((l) => (
          <li key={l.id} className="flex items-center gap-2 text-sm">
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap text-blue-500 border-blue-500/40 bg-blue-500/10">
              À rattacher
            </span>
            <span className="flex-grow min-w-0 truncate text-zinc-300" title={`Session ${l.id}`}>
              Claude Code · {l.folder}
            </span>
            <select
              value=""
              onChange={(e) => link(l.id, e.target.value)}
              className="bg-zinc-800 border border-zinc-700 rounded-lg text-[11px] px-2 py-1 w-44 focus:outline-none"
              aria-label={`Tâche de la session ${l.folder}`}
            >
              <option value="" disabled>
                Choisir la tâche…
              </option>
              {taskOptions}
            </select>
            <button
              onClick={() => link(l.id, null)}
              className="p-1 text-zinc-500 hover:text-zinc-200"
              title="Ignorer cette session"
              aria-label="Ignorer cette session"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </li>
        ))}
        {rows.map(({ task, generation: { state, startedAt, changedAt } }) => {
          const minutes = Math.floor((now - Date.parse(state === 'running' ? startedAt : changedAt)) / 60_000);
          const session = aiLinks.find((l) => l.status === 'linked' && l.taskId === task.id);
          return (
            <li key={task.id} className="flex items-center gap-2 text-sm">
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${GENERATION_STYLE[state].badge}`}>
                {GENERATION_STYLE[state].label}
              </span>
              <span className="flex-grow min-w-0 truncate text-zinc-300" title={taskLabel(task)}>
                {taskLabel(task)}
              </span>
              {session && (
                <label
                  className="relative p-1 text-zinc-500 hover:text-zinc-200 focus-within:text-zinc-200 cursor-pointer"
                  title={`Session Claude Code · ${session.folder} (cliquer pour changer de tâche)`}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <select
                    value={task.id}
                    onChange={(e) => link(session.id, e.target.value)}
                    className="absolute inset-0 w-full opacity-0 cursor-pointer"
                    aria-label={`Changer la tâche de la session ${session.folder}`}
                  >
                    {taskOptions}
                  </select>
                </label>
              )}
              <span className="text-[11px] text-zinc-500 whitespace-nowrap">
                {state === 'running' ? '' : 'depuis '}
                {minutes < 1 ? '< 1 min' : formatDuration(minutes * 60)}
              </span>
              {state === 'running' && (
                <>
                  <button onClick={() => set(task.id, 'blocked')} className={secondary} title="L'IA attend une réponse ou une autorisation">
                    <Hand className="w-3 h-3" /> Bloquée
                  </button>
                  <button onClick={() => set(task.id, 'review')} className={secondary} title="L'IA a fini : à relire">
                    <Check className="w-3 h-3" /> Finie
                  </button>
                </>
              )}
              {state === 'blocked' && (
                <button onClick={() => set(task.id, 'running')} className={secondary} title="L'IA a repris">
                  <Play className="w-3 h-3" /> Débloquée
                </button>
              )}
              {state === 'review' && (
                <button
                  onClick={() => dispatch({ type: 'GENERATION_REVIEW', id: task.id, now: Date.now() })}
                  className={`${button} bg-violet-500 text-white hover:bg-violet-400`}
                  title="Rendre la tâche active pour la relire"
                >
                  Relire
                </button>
              )}
              <button
                onClick={() => set(task.id, null)}
                className="p-1 text-zinc-500 hover:text-zinc-200"
                title="Ne plus suivre cette génération"
                aria-label="Ne plus suivre cette génération"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
