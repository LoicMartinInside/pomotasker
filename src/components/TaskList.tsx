import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Archive,
  ArchiveRestore,
  Bot,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  Eye,
  ListChecks,
  GripVertical,
  Minus,
  Pencil,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { logError, native } from '../native';
import { Action, groupKey, nextGenerationState, taskLabel, ticketUrl } from '../state';
import { Project, Settings, Task, TaskStatus } from '../types';
import { localDateKey } from '../utils/time';
import { GENERATION_STYLE } from './Generations';

interface Props {
  tasks: Task[];
  projects: Project[];
  activeTaskId: string | null;
  /** Tâches où l'IA attend l'utilisateur, dans l'ordre de passage. */
  waitingIds: string[];
  hideCompleted: boolean;
  collapsedGroups: string[];
  projectFilter: string | null;
  /** La journée a été planifiée aujourd'hui. */
  dayPlanned: boolean;
  /** Vue « Ma journée » : seules les tâches choisies sont affichées. */
  dayOnly: boolean;
  onPlanDay: () => void;
  settings: Settings;
  dispatch: (a: Action) => void;
  onSelect: (task: Task) => void;
  onDelete: (task: Task) => void;
  onGeneration: (task: Task) => void;
}

type StatusFilter = 'all' | 'todo' | 'done' | 'late';
type Block = { kind: 'task'; task: Task } | { kind: 'group'; key: string; tasks: Task[] };

function buildBlocks(tasks: Task[]): Block[] {
  const blocks: Block[] = [];
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = groupKey(task);
    if (!key) {
      blocks.push({ kind: 'task', task });
    } else if (groups.has(key)) {
      groups.get(key)!.push(task);
    } else {
      const list = [task];
      groups.set(key, list);
      blocks.push({ kind: 'group', key, tasks: list });
    }
  }
  return blocks;
}

/** Place juste après la tâche active les blocs où l'IA attend l'utilisateur ; l'ordre enregistré ne change pas. */
function waitingFirst(blocks: Block[], activeTaskId: string | null, waitingIds: string[]): Block[] {
  const ids = (b: Block) => (b.kind === 'task' ? [b.task.id] : b.tasks.map((t) => t.id));
  const isActive = (b: Block) => activeTaskId !== null && ids(b).includes(activeTaskId);
  const waiting = [...new Set(waitingIds.flatMap((id) => blocks.find((b) => ids(b).includes(id)) ?? []))].filter((b) => !isActive(b));
  const rest = blocks.filter((b) => !waiting.includes(b));
  rest.splice(rest.findIndex(isActive) + 1, 0, ...waiting);
  return rest;
}

function DueBadge({ due, done, today }: { due: string; done: boolean; today: string }) {
  const [, m, d] = due.split('-');
  const label = due === today ? "Aujourd'hui" : `${d}/${m}`;
  const late = !done && due < today;
  const cls = done
    ? 'text-zinc-600 border-zinc-800'
    : late
      ? 'text-red-400 border-red-500/40 bg-red-500/10'
      : due === today
        ? 'text-amber-400 border-amber-500/40 bg-amber-500/10'
        : 'text-zinc-400 border-zinc-700';
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${cls}`} title={`Échéance : ${due}`}>
      <CalendarDays className="w-3 h-3" />
      {late ? `En retard · ${label}` : label}
    </span>
  );
}

function TaskRow(props: {
  task: Task;
  project?: Project;
  projects: Project[];
  active: boolean;
  /** Tâche sur laquelle l'utilisateur passera ensuite, car l'IA l'attend. */
  next: boolean;
  grouped: boolean;
  today: string;
  dispatch: (a: Action) => void;
  onSelect: (t: Task) => void;
  onDelete: (t: Task) => void;
  onGeneration: (t: Task) => void;
  dragOver: boolean;
  dragHandlers: React.HTMLAttributes<HTMLDivElement>;
}) {
  const { task, active, dispatch } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  const done = task.status === TaskStatus.DONE;
  const planned = task.plannedFor === props.today;
  const generation = task.generation && GENERATION_STYLE[task.generation.state];
  const generationAction = nextGenerationState(task) === 'review' ? 'Génération IA finie : à relire' : 'Lancer une génération IA';
  const overflow = Math.max(0, task.completed_cycles - task.estimated);

  const commit = () => {
    if (draft.trim() && draft.trim() !== task.title) dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { title: draft } });
    else setDraft(task.title);
    setEditing(false);
  };

  return (
    <motion.div layout="position" initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, scale: 0.97 }}>
      {/* div natif : motion intercepte onDragStart/onDragEnd, incompatibles avec le glisser-déposer HTML5 */}
      <div
        className={`group relative flex items-center gap-3 ${props.grouped ? 'p-3' : 'p-4'} rounded-2xl border transition-colors ${
          active ? 'bg-emerald-500/5 border-emerald-500/30' : 'bg-zinc-900/30 border-zinc-800 hover:border-zinc-700'
        } ${props.dragOver ? 'ring-1 ring-emerald-500/50' : ''}`}
        {...props.dragHandlers}
      >
        <span className="cursor-grab text-zinc-700 hover:text-zinc-500 -ml-1" title="Glisser pour réordonner">
          <GripVertical className="w-4 h-4" />
        </span>
        <button
          onClick={() => dispatch({ type: 'TASK_TOGGLE_DONE', id: task.id, now: Date.now() })}
          className={`flex-shrink-0 transition-colors ${done ? 'text-emerald-500' : 'text-zinc-600 hover:text-zinc-400'}`}
          aria-label={done ? 'Rouvrir la tâche' : 'Marquer comme terminée'}
          title={done ? 'Rouvrir' : 'Terminer'}
        >
          {done ? <CheckCircle2 className="w-6 h-6" /> : <Circle className="w-6 h-6" />}
        </button>

        <div className="flex-grow min-w-0">
          {editing ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') {
                  setDraft(task.title);
                  setEditing(false);
                }
              }}
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1 text-sm focus:outline-none focus:border-emerald-500/50"
            />
          ) : (
            <h3
              onClick={() => props.onSelect(task)}
              onDoubleClick={() => {
                setDraft(task.title);
                setEditing(true);
              }}
              className={`font-medium truncate flex items-center gap-2 ${done ? 'text-zinc-500 line-through cursor-default' : 'text-zinc-200 cursor-pointer'}`}
              title={done ? task.title : 'Cliquer pour sélectionner, double-cliquer pour renommer'}
            >
              {props.project && !props.grouped && (
                <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: props.project.color }} title={props.project.name} />
              )}
              <span className="truncate">{task.title}</span>
            </h3>
          )}
          <div className="flex items-center gap-3 mt-1 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {Array.from({ length: task.estimated }, (_, i) => (
                <div key={i} className={`w-1.5 h-1.5 rounded-full ${i < task.completed_cycles ? 'bg-emerald-500' : 'bg-zinc-800'}`} />
              ))}
              {Array.from({ length: Math.min(overflow, 10) }, (_, i) => (
                <div key={`o${i}`} className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Dépassement de l'estimation" />
              ))}
            </div>
            <span className={`text-[10px] font-bold uppercase ${overflow ? 'text-amber-500/80' : 'text-zinc-600'}`}>
              {task.completed_cycles} / {task.estimated}
            </span>
            {planned && !done && (
              <span className="text-emerald-500" title="Prévue aujourd'hui">
                <ListChecks className="w-3 h-3" />
              </span>
            )}
            {props.next && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500 text-black" title="L'IA vous attend : c'est votre prochaine tâche">
                Suivante
              </span>
            )}
            {generation && (
              <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${generation.badge}`}>
                <Bot className="w-3 h-3" />
                {generation.label}
              </span>
            )}
            {task.dueDate && <DueBadge due={task.dueDate} done={done} today={props.today} />}
            {props.project && !props.grouped && <span className="text-[10px] text-zinc-500 truncate">{props.project.name}</span>}
          </div>
        </div>

        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          {!done && (
            <button
              onClick={() => props.onGeneration(task)}
              className={`p-1.5 ${task.generation ? 'text-violet-500 hover:text-violet-400' : 'text-zinc-500 hover:text-zinc-200'}`}
              title={generationAction}
              aria-label={generationAction}
            >
              <Bot className="w-3.5 h-3.5" />
            </button>
          )}
          {!done && (
            <button
              onClick={() => dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { plannedFor: planned ? null : props.today } })}
              className={`p-1.5 ${planned ? 'text-emerald-500 hover:text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'}`}
              title={planned ? 'Retirer de ma journée' : 'Ajouter à ma journée'}
              aria-label={planned ? 'Retirer de ma journée' : 'Ajouter à ma journée'}
            >
              <ListChecks className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={() => dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { estimated: task.estimated - 1 } })}
            className="p-1.5 text-zinc-500 hover:text-zinc-200"
            title="Diminuer l'estimation"
            aria-label="Diminuer l'estimation"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { estimated: task.estimated + 1 } })}
            className="p-1.5 text-zinc-500 hover:text-zinc-200"
            title="Augmenter l'estimation"
            aria-label="Augmenter l'estimation"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <label className="relative p-1.5 text-zinc-500 hover:text-zinc-200 cursor-pointer" title="Échéance">
            <CalendarDays className="w-3.5 h-3.5" />
            <input
              type="date"
              value={task.dueDate ?? ''}
              onChange={(e) => dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { dueDate: e.target.value || null } })}
              className="absolute inset-0 opacity-0 cursor-pointer"
              aria-label="Échéance"
            />
          </label>
          {props.projects.length > 0 && !task.usId && (
            <select
              value={task.projectId ?? ''}
              onChange={(e) => dispatch({ type: 'TASK_UPDATE', id: task.id, patch: { projectId: e.target.value || null } })}
              className="bg-zinc-800 border border-zinc-700 rounded-md text-[10px] px-1 py-0.5 max-w-[90px] focus:outline-none"
              aria-label="Projet"
              title="Projet"
            >
              <option value="">Sans projet</option>
              {props.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => {
              setDraft(task.title);
              setEditing(true);
            }}
            className="p-1.5 text-zinc-500 hover:text-zinc-200"
            title="Renommer"
            aria-label="Renommer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => props.onDelete(task)} className="p-1.5 text-zinc-500 hover:text-red-400" title="Supprimer" aria-label="Supprimer">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        {active && <div className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1 w-1 h-8 bg-emerald-500 rounded-full" />}
      </div>
    </motion.div>
  );
}

export function TaskList(p: Props) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const today = localDateKey();
  const projectById = new Map(p.projects.map((x) => [x.id, x]));

  const live = p.tasks.filter((t) => !t.archived);
  const archived = p.tasks.filter((t) => t.archived);
  const q = search.trim().toLowerCase();
  const filtersActive = !!q || statusFilter !== 'all' || !!p.projectFilter;

  const dayTasks = live.filter((t) => t.plannedFor === today);
  const counted = p.dayOnly ? dayTasks : live;
  const canPlan = live.some((t) => t.status !== TaskStatus.DONE);

  const visible = live.filter((t) => {
    if (p.dayOnly && t.plannedFor !== today) return false;
    const done = t.status === TaskStatus.DONE;
    if (p.hideCompleted && done && t.finished_at && localDateKey(t.finished_at) !== today) return false;
    if (p.projectFilter && t.projectId !== p.projectFilter) return false;
    if (statusFilter === 'todo' && done) return false;
    if (statusFilter === 'done' && !done) return false;
    if (statusFilter === 'late' && (done || !t.dueDate || t.dueDate >= today)) return false;
    if (q && !taskLabel(t).toLowerCase().includes(q)) return false;
    return true;
  });
  const blocks = waitingFirst(buildBlocks(visible), p.activeTaskId, p.waitingIds);
  const oldDone = live.filter((t) => t.status === TaskStatus.DONE && t.finished_at && localDateKey(t.finished_at) !== today);
  const lateCount = live.filter((t) => t.status !== TaskStatus.DONE && t.dueDate && t.dueDate < today).length;

  const dragHandlers = (task: Task): React.HTMLAttributes<HTMLDivElement> => ({
    draggable: true,
    onDragStart: (e) => {
      setDragId(task.id);
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragOver: (e) => {
      if (!dragId) return;
      e.preventDefault();
      setOverId(task.id);
    },
    onDragLeave: () => setOverId((id) => (id === task.id ? null : id)),
    onDrop: (e) => {
      e.preventDefault();
      if (dragId) p.dispatch({ type: 'TASK_MOVE', fromId: dragId, toId: task.id });
      setDragId(null);
      setOverId(null);
    },
    onDragEnd: () => {
      setDragId(null);
      setOverId(null);
    },
  });

  const row = (task: Task, grouped: boolean) => (
    <TaskRow
      key={task.id}
      task={task}
      project={task.projectId ? projectById.get(task.projectId) : undefined}
      projects={p.projects}
      grouped={grouped}
      today={today}
      active={p.activeTaskId === task.id}
      next={p.waitingIds[0] === task.id}
      dispatch={p.dispatch}
      onSelect={p.onSelect}
      onDelete={p.onDelete}
      onGeneration={p.onGeneration}
      dragOver={overId === task.id && dragId !== task.id}
      dragHandlers={dragHandlers(task)}
    />
  );

  const chip = (active: boolean) =>
    `px-2.5 py-1 rounded-full text-[11px] border transition-colors ${
      active ? 'border-emerald-500/60 text-emerald-400 bg-emerald-500/10' : 'border-zinc-800 text-zinc-500 hover:text-zinc-300'
    }`;

  return (
    <>
      {!p.dayPlanned && canPlan && (
        <div className="mb-6 flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5">
          <p className="text-sm text-zinc-300">Quelles tâches comptez-vous faire aujourd'hui ?</p>
          <button
            onClick={p.onPlanDay}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500 text-black text-xs font-bold whitespace-nowrap hover:bg-emerald-400"
          >
            <ListChecks className="w-3.5 h-3.5" /> Planifier ma journée
          </button>
        </div>
      )}
      {p.dayPlanned && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button className={chip(p.dayOnly)} aria-pressed={p.dayOnly} onClick={() => p.dispatch({ type: 'UI_UPDATE', patch: { todayOnly: true } })}>
            Ma journée ({dayTasks.filter((t) => t.status === TaskStatus.DONE).length}/{dayTasks.length})
          </button>
          <button className={chip(!p.dayOnly)} aria-pressed={!p.dayOnly} onClick={() => p.dispatch({ type: 'UI_UPDATE', patch: { todayOnly: false } })}>
            Toutes les tâches
          </button>
          {canPlan && (
            <button onClick={p.onPlanDay} className="ml-auto text-[11px] text-zinc-500 hover:text-zinc-300 underline">
              Modifier ma journée
            </button>
          )}
        </div>
      )}

      {/* Recherche et filtres */}
      <div className="mb-6 space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-grow">
            <Search className="w-4 h-4 text-zinc-600 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher une tâche ou une US…"
              className="w-full bg-zinc-900/50 border border-zinc-800 rounded-xl pl-9 pr-8 py-2 text-sm focus:outline-none focus:border-emerald-500/40"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-zinc-500" aria-label="Effacer">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="bg-zinc-900/50 border border-zinc-800 rounded-xl px-3 text-sm text-zinc-300 focus:outline-none"
            aria-label="Filtrer par statut"
          >
            <option value="all">Toutes</option>
            <option value="todo">À faire</option>
            <option value="done">Terminées</option>
            <option value="late">En retard{lateCount ? ` (${lateCount})` : ''}</option>
          </select>
        </div>
        {p.projects.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <button className={chip(!p.projectFilter)} onClick={() => p.dispatch({ type: 'UI_UPDATE', patch: { projectFilter: null } })}>
              Tous les projets
            </button>
            {p.projects.map((proj) => (
              <button
                key={proj.id}
                className={`${chip(p.projectFilter === proj.id)} flex items-center gap-1.5`}
                onClick={() =>
                  p.dispatch({ type: 'UI_UPDATE', patch: { projectFilter: p.projectFilter === proj.id ? null : proj.id } })
                }
              >
                <span className="w-2 h-2 rounded-full" style={{ background: proj.color }} />
                {proj.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-sm font-bold uppercase tracking-widest text-zinc-500">Tâches</h2>
          {!p.hideCompleted && oldDone.length > 0 && (
            <button
              onClick={() => p.dispatch({ type: 'UI_UPDATE', patch: { hideCompleted: true } })}
              className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-500 hover:text-emerald-400 transition-colors bg-emerald-500/10 px-2 py-1 rounded-md"
              title="Masquer les tâches terminées les jours précédents"
            >
              <Sun className="w-3 h-3" />
              Début de journée
            </button>
          )}
          {oldDone.length > 0 && (
            <button
              onClick={() => p.dispatch({ type: 'TASKS_ARCHIVE_DONE', beforeDay: today })}
              className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500 hover:text-zinc-300 transition-colors bg-zinc-800/60 px-2 py-1 rounded-md"
              title="Ranger aux archives les tâches terminées avant aujourd'hui"
            >
              <Archive className="w-3 h-3" />
              Archiver ({oldDone.length})
            </button>
          )}
        </div>
        <div className="text-xs text-zinc-500">
          {counted.filter((t) => t.status === TaskStatus.DONE).length} / {counted.length} terminées
        </div>
      </div>

      <div className="space-y-3">
        <AnimatePresence initial={false} mode="popLayout">
          {blocks.map((block) => {
            if (block.kind === 'task') return row(block.task, false);
            const collapsed = p.collapsedGroups.includes(block.key) && !q;
            const first = block.tasks[0];
            const allInGroup = live.filter((t) => groupKey(t) === block.key);
            const doneCount = allInGroup.filter((t) => t.status === TaskStatus.DONE).length;
            const url = first.usId ? ticketUrl(p.settings, first.usId) : null;
            const containsActive = allInGroup.some((t) => t.id === p.activeTaskId);
            const project = first.projectId ? projectById.get(first.projectId) : undefined;
            return (
              <motion.div
                key={`g:${block.key}`}
                layout="position"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className={`rounded-2xl border ${containsActive ? 'border-emerald-500/20' : 'border-zinc-800/70'} bg-zinc-900/20`}
              >
                <div className="flex items-center gap-2 px-4 py-3">
                  <button
                    onClick={() => p.dispatch({ type: 'GROUP_TOGGLE', key: block.key })}
                    className="flex items-center gap-2 flex-grow min-w-0 text-left"
                    aria-expanded={!collapsed}
                  >
                    {collapsed ? <ChevronRight className="w-4 h-4 text-zinc-500" /> : <ChevronDown className="w-4 h-4 text-zinc-500" />}
                    {project && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: project.color }} title={project.name} />}
                    <span className="text-xs font-bold uppercase tracking-widest text-blue-400 truncate">
                      {first.templateName ?? 'US'} {first.usId}
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      {doneCount}/{allInGroup.length}
                    </span>
                    <span className="flex-grow h-1 bg-zinc-800 rounded-full overflow-hidden max-w-[120px] ml-2">
                      <span className="block h-full bg-blue-500/70" style={{ width: `${(doneCount / allInGroup.length) * 100}%` }} />
                    </span>
                  </button>
                  {p.projects.length > 0 && (
                    <select
                      value={first.projectId ?? ''}
                      onChange={(e) => {
                        for (const t of allInGroup) {
                          p.dispatch({ type: 'TASK_UPDATE', id: t.id, patch: { projectId: e.target.value || null } });
                        }
                      }}
                      className="bg-transparent border border-zinc-800 rounded-md text-[10px] px-1 py-0.5 max-w-[100px] text-zinc-500 focus:outline-none"
                      aria-label="Projet du groupe"
                      title="Projet du groupe"
                    >
                      <option value="">Sans projet</option>
                      {p.projects.map((proj) => (
                        <option key={proj.id} value={proj.id}>
                          {proj.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {url && (
                    <button
                      onClick={() => void native.openTicket(url).catch(logError('Ouverture du ticket impossible'))}
                      className="p-1.5 text-zinc-500 hover:text-blue-400"
                      title="Ouvrir le ticket"
                      aria-label="Ouvrir le ticket"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {!collapsed && <div className="space-y-2 px-2 pb-2">{block.tasks.map((t) => row(t, true))}</div>}
              </motion.div>
            );
          })}
        </AnimatePresence>

        {live.length === 0 && (
          <div className="py-12 text-center border-2 border-dashed border-zinc-900 rounded-3xl">
            <p className="text-zinc-600 text-sm">Aucune tâche. Ajoutez-en une ci-dessus pour commencer.</p>
          </div>
        )}
        {live.length > 0 && visible.length === 0 && !filtersActive && p.dayOnly && (
          <p className="py-8 text-center text-sm text-zinc-600">Aucune tâche prévue aujourd'hui.</p>
        )}
        {live.length > 0 && visible.length === 0 && filtersActive && (
          <p className="py-8 text-center text-sm text-zinc-600">Aucune tâche ne correspond aux filtres.</p>
        )}

        {p.hideCompleted && oldDone.length > 0 && (
          <button
            onClick={() => p.dispatch({ type: 'UI_UPDATE', patch: { hideCompleted: false } })}
            className="w-full py-4 mt-4 flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-widest text-zinc-500 hover:text-zinc-300 transition-colors border border-dashed border-zinc-800 rounded-2xl hover:bg-zinc-900/30"
          >
            <Eye className="w-4 h-4" />
            Afficher les tâches terminées
          </button>
        )}

        {archived.length > 0 && (
          <div className="pt-6">
            <button
              onClick={() => setShowArchived((v) => !v)}
              className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-zinc-600 hover:text-zinc-400"
              aria-expanded={showArchived}
            >
              {showArchived ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <Archive className="w-3.5 h-3.5" /> Archives ({archived.length})
            </button>
            {showArchived && (
              <div className="mt-3 space-y-1">
                {archived
                  .filter((t) => !q || taskLabel(t).toLowerCase().includes(q))
                  .map((t) => (
                    <div key={t.id} className="group flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-zinc-900/40 text-sm">
                      <CheckCircle2 className="w-4 h-4 text-zinc-700 flex-shrink-0" />
                      <span className="flex-grow truncate text-zinc-500">{taskLabel(t)}</span>
                      <span className="text-[10px] text-zinc-600">{t.finished_at ? localDateKey(t.finished_at) : ''}</span>
                      <button
                        onClick={() => p.dispatch({ type: 'TASK_UNARCHIVE', id: t.id })}
                        className="p-1 text-zinc-600 hover:text-zinc-300 opacity-0 group-hover:opacity-100"
                        title="Sortir des archives"
                        aria-label="Sortir des archives"
                      >
                        <ArchiveRestore className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => p.onDelete(t)}
                        className="p-1 text-zinc-600 hover:text-red-400 opacity-0 group-hover:opacity-100"
                        title="Supprimer"
                        aria-label="Supprimer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
