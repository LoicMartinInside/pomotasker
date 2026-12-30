import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Bot, Clock, Coffee, Mail, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { native } from '../native';
import { Action, generationCounts, splitByDay, taskLabel, todayStats } from '../state';
import { AppState, SessionKind, Task, WorkSession } from '../types';
import {
  addDays,
  formatDuration,
  formatTimeHM,
  fromDateTimeLocal,
  localDateKey,
  toDateTimeLocal,
} from '../utils/time';

interface Props {
  state: AppState;
  now: number;
  dispatch: (a: Action) => void;
  isLight: boolean;
}

const KIND_STYLE = {
  focus: { color: 'text-emerald-500', label: 'Focus' },
  meeting: { color: 'text-amber-500', label: 'Réunion' },
  messages: { color: 'text-pink-500', label: 'Messagerie' },
  break: { color: 'text-blue-500', label: 'Pause' },
  ai: { color: 'text-violet-500', label: 'IA' },
} as const;

type Range = 1 | 7 | 14;

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="p-4 bg-zinc-900/40 border border-zinc-800 rounded-2xl">
      <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-1">{label}</div>
      <div className="text-xl font-bold tabular-nums">{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 mt-0.5">{sub}</div>}
    </div>
  );
}

function SessionForm(props: {
  initial: WorkSession | null;
  tasks: Task[];
  onSave: (s: WorkSession) => void;
  onCancel: () => void;
}) {
  const now = new Date();
  const init = props.initial;
  const [kind, setKind] = useState<SessionKind>(init?.kind ?? 'focus');
  const [taskId, setTaskId] = useState(init?.taskId ?? props.tasks[0]?.id ?? '');
  const [label, setLabel] = useState(init && init.kind !== 'focus' && init.kind !== 'ai' ? init.taskTitle : '');
  const [start, setStart] = useState(toDateTimeLocal(init?.startTime ?? new Date(now.getTime() - 25 * 60_000).toISOString()));
  const [end, setEnd] = useState(toDateTimeLocal(init?.endTime ?? now.toISOString()));
  const [error, setError] = useState<string | null>(null);

  const hasTask = kind === 'focus' || kind === 'ai';

  const save = () => {
    const s = fromDateTimeLocal(start);
    const e = fromDateTimeLocal(end);
    if (!s || !e) return setError('Dates invalides.');
    const duration = Math.round((Date.parse(e) - Date.parse(s)) / 1000);
    if (duration <= 0) return setError('La fin doit être après le début.');
    if (duration > 12 * 3600) return setError('Une session ne peut pas dépasser 12 h.');
    let session: WorkSession;
    if (hasTask) {
      const task = props.tasks.find((t) => t.id === taskId);
      if (!task && !init?.taskTitle) return setError('Choisissez une tâche.');
      session = {
        id: init?.id ?? crypto.randomUUID(),
        kind,
        taskId: task?.id ?? init?.taskId,
        taskTitle: task ? taskLabel(task) : init!.taskTitle,
        usId: task ? task.usId : init?.usId,
        templateName: task ? task.templateName : init?.templateName,
        projectId: task ? task.projectId : init?.projectId,
        startTime: s,
        endTime: e,
        duration,
        completedPomodoro: kind === 'focus' ? init?.completedPomodoro : undefined,
      };
    } else {
      session = {
        id: init?.id ?? crypto.randomUUID(),
        kind,
        taskTitle: label.trim() || KIND_STYLE[kind].label,
        calendarEventId: kind === 'meeting' ? init?.calendarEventId : undefined,
        startTime: s,
        endTime: e,
        duration,
      };
    }
    props.onSave(session);
  };

  const field = 'bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-emerald-500/50';
  const deletedTask = (init?.kind === 'focus' || init?.kind === 'ai') && init.taskId && !props.tasks.some((t) => t.id === init.taskId);

  return (
    <div className="p-4 bg-zinc-900/60 border border-zinc-700 rounded-2xl space-y-3">
      <div className="flex gap-2">
        <select value={kind} onChange={(e) => setKind(e.target.value as SessionKind)} className={field}>
          <option value="focus">Focus</option>
          <option value="meeting">Réunion</option>
          <option value="messages">Messagerie</option>
          <option value="break">Pause</option>
          <option value="ai">IA</option>
        </select>
        {hasTask ? (
          <select value={deletedTask ? '' : taskId} onChange={(e) => setTaskId(e.target.value)} className={`${field} flex-grow min-w-0`}>
            {deletedTask && <option value="">{init!.taskTitle} (supprimée)</option>}
            {props.tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {taskLabel(t)}
              </option>
            ))}
          </select>
        ) : (
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Libellé" className={`${field} flex-grow`} />
        )}
      </div>
      <div className="flex flex-wrap gap-2 items-center text-xs text-zinc-400">
        <label className="flex items-center gap-2">
          Début <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={field} />
        </label>
        <label className="flex items-center gap-2">
          Fin <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={field} />
        </label>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={props.onCancel} className="px-3 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700">
          Annuler
        </button>
        <button onClick={save} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-500 text-black hover:bg-emerald-400">
          Enregistrer
        </button>
      </div>
    </div>
  );
}

export function Timeline({ state, now, dispatch, isLight }: Props) {
  const [range, setRange] = useState<Range>(7);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [limit, setLimit] = useState(15);

  const days = useMemo(() => {
    const today = new Date(now);
    return Array.from({ length: range }, (_, i) => localDateKey(addDays(today, i - range + 1)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, localDateKey(now)]);

  const chartData = useMemo(() => {
    const data = new Map(days.map((d) => [d, { focus: 0, meeting: 0, messages: 0, break: 0, ai: 0 }]));
    for (const s of state.sessions) {
      // Une session qui passe minuit est répartie sur les deux jours.
      for (const [day, secs] of splitByDay(s)) {
        const entry = data.get(day);
        if (entry) entry[s.kind] += secs / 60;
      }
    }
    return days.map((d) => {
      const [, m, day] = d.split('-');
      const v = data.get(d)!;
      return { name: `${day}/${m}`, focus: Math.round(v.focus), meeting: Math.round(v.meeting), messages: Math.round(v.messages), break: Math.round(v.break), ai: Math.round(v.ai) };
    });
  }, [days, state.sessions]);

  const stats = todayStats(state, now);
  const generating = generationCounts(state.tasks).running;
  const daySet = new Set(days);
  const [kindFilter, setKindFilter] = useState<'all' | SessionKind>('all');
  const rangeSessions = state.sessions.filter(
    (s) => splitByDay(s).some(([d]) => daySet.has(d)) && (kindFilter === 'all' || s.kind === kindFilter),
  );
  const grid = isLight ? '#e4e4e7' : '#27272a';
  const axis = '#71717a';

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-8">
      <div>
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-3">Récapitulatif du jour</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label="Focus" value={formatDuration(stats.focus)} />
          <Stat label="Réunions" value={formatDuration(stats.meeting)} />
          <Stat label="Messagerie" value={formatDuration(stats.messages)} />
          <Stat label="Pauses" value={formatDuration(stats.break)} />
          <Stat
            label="Temps IA"
            value={formatDuration(stats.ai)}
            sub={generating ? `+ ${generating} en cours, à compter une fois finie${generating > 1 ? 's' : ''}` : undefined}
          />
          <Stat
            label="Pomodoros complets"
            value={stats.goal ? `${stats.pomodoros} / ${stats.goal}` : String(stats.pomodoros)}
            sub={stats.goal ? (stats.pomodoros >= stats.goal ? 'Objectif atteint 🎯' : `Encore ${stats.goal - stats.pomodoros}`) : undefined}
          />
          <Stat
            label="Tâches terminées"
            value={String(stats.doneTasks.length)}
            sub={stats.doneTasks.length ? `Réalisé ${stats.actual} / estimé ${stats.estimated} Pomodoros` : undefined}
          />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Répartition (minutes)</h3>
          <div className="flex bg-zinc-900 rounded-lg p-1">
            {([1, 7, 14] as Range[]).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${
                  range === r ? 'bg-zinc-800 text-zinc-50 shadow-sm' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {r === 1 ? "Aujourd'hui" : `${r} jours`}
              </button>
            ))}
          </div>
        </div>
        <div className="h-[280px] w-full bg-zinc-900/30 border border-zinc-800 rounded-3xl p-6">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke={grid} vertical={false} />
              <XAxis dataKey="name" stroke={axis} fontSize={10} tickLine={false} axisLine={false} />
              <YAxis stroke={axis} fontSize={10} tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--color-zinc-900)',
                  border: '1px solid var(--color-zinc-800)',
                  borderRadius: '12px',
                  fontSize: '12px',
                  color: 'var(--color-zinc-200)',
                }}
                cursor={{ fill: grid, opacity: 0.4 }}
                formatter={(v) => `${v} min`}
              />
              <Legend verticalAlign="top" align="right" iconType="circle" wrapperStyle={{ fontSize: '10px', paddingBottom: '16px' }} />
              <Bar dataKey="focus" name="Focus" stackId="a" fill="#10b981" />
              <Bar dataKey="meeting" name="Réunion" stackId="a" fill="#f59e0b" />
              <Bar dataKey="messages" name="Messagerie" stackId="a" fill="#ec4899" />
              <Bar dataKey="break" name="Pause" stackId="a" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              {/* Barre séparée : ce temps se déroule en parallèle du reste. */}
              <Bar dataKey="ai" name="IA" stackId="b" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">
              Sessions ({range === 1 ? "aujourd'hui" : `${range} derniers jours`})
            </h3>
            <select
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'all' | SessionKind)}
              className="bg-zinc-900 border border-zinc-800 rounded-md text-[10px] px-1.5 py-0.5 text-zinc-400 focus:outline-none"
              aria-label="Type de session"
            >
              <option value="all">Tous types</option>
              <option value="focus">Focus</option>
              <option value="meeting">Réunions</option>
              <option value="messages">Messagerie</option>
              <option value="break">Pauses</option>
              <option value="ai">IA</option>
            </select>
          </div>
          <button
            onClick={() => setEditing('new')}
            className="text-[10px] font-bold uppercase tracking-widest text-emerald-500 hover:text-emerald-400 flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> Ajouter une session
          </button>
        </div>

        {editing === 'new' && (
          <SessionForm
            initial={null}
            tasks={state.tasks}
            onCancel={() => setEditing(null)}
            onSave={(session) => {
              dispatch({ type: 'SESSION_ADD', session });
              setEditing(null);
            }}
          />
        )}

        <div className="space-y-2">
          {rangeSessions.slice(0, limit).map((s) =>
            editing === s.id ? (
              <SessionForm
                key={s.id}
                initial={s}
                tasks={state.tasks}
                onCancel={() => setEditing(null)}
                onSave={(session) => {
                  dispatch({ type: 'SESSION_UPDATE', session });
                  setEditing(null);
                }}
              />
            ) : (
              <div
                key={s.id}
                className="group flex items-center justify-between gap-3 p-4 bg-zinc-900/30 border border-zinc-800 rounded-2xl"
              >
                <div className="flex flex-col min-w-0">
                  <span className="text-sm font-medium text-zinc-200 truncate flex items-center gap-2">
                    {s.kind === 'meeting' && <Users className="w-3.5 h-3.5 text-amber-500 flex-shrink-0" />}
                    {s.kind === 'messages' && <Mail className="w-3.5 h-3.5 text-pink-500 flex-shrink-0" />}
                    {s.kind === 'break' && <Coffee className="w-3.5 h-3.5 text-blue-500 flex-shrink-0" />}
                    {s.kind === 'ai' && <Bot className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" />}
                    {s.taskTitle}
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    {range > 1 && `${new Date(s.startTime).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' })} · `}
                    {formatTimeHM(s.startTime)} – {formatTimeHM(s.endTime)}
                    {s.completedPomodoro && ' · Pomodoro complet'}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <div className="flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button onClick={() => setEditing(s.id)} className="p-1.5 text-zinc-500 hover:text-zinc-200" title="Modifier" aria-label="Modifier">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={async () => {
                        if (await native.confirm('Supprimer cette session ?', 'Supprimer')) dispatch({ type: 'SESSION_DELETE', id: s.id });
                      }}
                      className="p-1.5 text-zinc-500 hover:text-red-400"
                      title="Supprimer"
                      aria-label="Supprimer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <Clock className={`w-3 h-3 ${KIND_STYLE[s.kind].color}`} />
                  <span className={`text-xs font-bold ${KIND_STYLE[s.kind].color}`}>
                    {formatDuration(s.duration)}
                  </span>
                </div>
              </div>
            ),
          )}
          {rangeSessions.length > limit && (
            <button
              onClick={() => setLimit((l) => l + 30)}
              className="w-full py-3 text-xs font-bold uppercase tracking-widest text-zinc-500 hover:text-zinc-300 border border-dashed border-zinc-800 rounded-2xl"
            >
              Afficher plus ({rangeSessions.length - limit} restantes)
            </button>
          )}
          {rangeSessions.length === 0 && editing !== 'new' && (
            <div className="text-center py-12 text-zinc-600">
              <Clock className="w-12 h-12 mx-auto mb-4 opacity-20" />
              <p className="text-sm">Aucune session sur cette période.</p>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}
