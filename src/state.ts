import {
  AiLink,
  AiReport,
  AppState,
  Generation,
  GenerationState,
  MeetingState,
  Project,
  Settings,
  SoundId,
  Task,
  TaskStatus,
  TaskTemplate,
  ThemeId,
  TimerMode,
  WorkSession,
} from './types';
import { DEFAULT_SHORTCUTS, migrateShortcuts } from './shortcuts';
import { formatTimeHM, localDateKey } from './utils/time';

/** Une session plus courte que ce seuil (en secondes) n'est pas enregistrée. */
export const MIN_SESSION_SECONDS = 10;
/** Au-delà de ce retard (rechargement tardif), on n'enchaîne pas automatiquement la phase suivante. */
export const OVERDUE_GRACE_MS = 60_000;
const MAX_DISMISSED = 200;
const MAX_AI_LINKS = 100;
/** Au-delà, on ne devine plus à quelle tâche correspond un prompt. */
const AI_PROMPT_FRESH_MS = 2 * 60_000;
/** Durée pendant laquelle une tâche confiée avec D ou G attend sa session. */
const AI_DELEGATED_MS = 10 * 60_000;
/** Une session inconnue et muette depuis plus longtemps n'est pas proposée. */
const AI_STALE_MS = 12 * 3600_000;

export const DEFAULT_SETTINGS: Settings = {
  workDuration: 25,
  breakDuration: 5,
  longBreakEnabled: true,
  longBreakDuration: 15,
  longBreakInterval: 4,
  soundEnabled: true,
  soundId: 'bip',
  volume: 60,
  notificationsEnabled: false,
  ticketUrlTemplate: '',
  dailyGoal: 0,
  idleDetection: false,
  idleMinutes: 5,
  theme: 'dark',
  autoPip: false,
  closeToTray: true,
  globalShortcut: false,
  shortcuts: DEFAULT_SHORTCUTS,
  planReminder: true,
  planReminderTime: '09:00',
  maxGenerations: 3,
  messagesCheckMinutes: 10,
  aiNotifications: true,
  calendar: { autoMeeting: true, onlyAccepted: true, requireAttendees: true },
};

export const DEFAULT_TEMPLATES: TaskTemplate[] = [
  { id: 'default-us', name: 'User Story', stages: ['Analyse', 'Dev', 'Test', 'Review'] },
];

export const PROJECT_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#a855f7', '#ec4899', '#14b8a6', '#84cc16'];

export function createInitialState(): AppState {
  return {
    version: 2,
    tasks: [],
    projects: [],
    templates: DEFAULT_TEMPLATES,
    selectedTemplateId: DEFAULT_TEMPLATES[0].id,
    sessions: [],
    settings: DEFAULT_SETTINGS,
    timer: {
      mode: TimerMode.WORK,
      endAt: null,
      timeLeft: DEFAULT_SETTINGS.workDuration * 60,
      cyclesSinceLongBreak: 0,
      activeTaskId: null,
      sessionStart: null,
      sessionTaskId: null,
    },
    meeting: null,
    aiLinks: [],
    dismissedEventIds: [],
    ui: { hideCompleted: false, isCompact: false, collapsedGroups: [], projectFilter: null, dayPlannedOn: null, planRemindedOn: null, todayOnly: false },
  };
}

// --- Sélecteurs / helpers ---------------------------------------------------

export function taskLabel(task: Pick<Task, 'title' | 'usId' | 'templateName'>): string {
  return task.usId ? `[${task.templateName ?? 'US'}-${task.usId}] ${task.title}` : task.title;
}

export function groupKey(task: Pick<Task, 'usId' | 'templateName'>): string | null {
  return task.usId ? `${task.templateName ?? 'US'}-${task.usId}` : null;
}

export function phaseSeconds(settings: Settings, mode: TimerMode): number {
  switch (mode) {
    case TimerMode.WORK:
      return settings.workDuration * 60;
    case TimerMode.LONG_BREAK:
      return settings.longBreakDuration * 60;
    default:
      return settings.breakDuration * 60;
  }
}

export function isRunning(state: AppState): boolean {
  return state.timer.endAt !== null;
}

export function remainingSeconds(state: AppState, now: number): number {
  const { endAt, timeLeft } = state.timer;
  if (endAt === null) return timeLeft;
  return Math.max(0, Math.ceil((endAt - now) / 1000));
}

export function activeTask(state: AppState): Task | undefined {
  return state.tasks.find((t) => t.id === state.timer.activeTaskId);
}

export type GenerationCounts = Record<GenerationState, number>;

export function generationCounts(tasks: Task[]): GenerationCounts {
  const counts: GenerationCounts = { running: 0, blocked: 0, review: 0 };
  for (const t of tasks) if (t.generation) counts[t.generation.state]++;
  return counts;
}

/** Ex. « 1 bloquée · 1 à relire · 2 en cours » ; vide s'il n'y a aucune génération. */
export function generationSummary({ running, blocked, review }: GenerationCounts): string {
  return [blocked && `${blocked} bloquée${blocked > 1 ? 's' : ''}`, review && `${review} à relire`, running && `${running} en cours`]
    .filter(Boolean)
    .join(' · ');
}

/** État suivant avec le bouton ou la touche G : lancer, marquer comme finie, relancer. */
export function nextGenerationState(task: Task): GenerationState {
  return task.generation?.state === 'running' ? 'review' : 'running';
}

/** Jour affiché par la vue « Ma journée », ou undefined si toutes les tâches sont affichées. */
export function dayInView(state: AppState, now: number): string | undefined {
  const today = localDateKey(now);
  return state.ui.todayOnly && state.ui.dayPlannedOn === today ? today : undefined;
}

/** Vrai s'il faut envoyer le rappel : heure atteinte, journée non planifiée, au moins une tâche à faire. */
export function planReminderDue(state: AppState, now: number): boolean {
  const today = localDateKey(now);
  return (
    state.settings.planReminder &&
    state.ui.planRemindedOn !== today &&
    state.ui.dayPlannedOn !== today &&
    formatTimeHM(iso(now)) >= state.settings.planReminderTime &&
    state.tasks.some((t) => !t.archived && t.status !== TaskStatus.DONE)
  );
}

/** Vrai s'il reste moins de focus que la durée d'une pause courte : trop peu pour entamer une autre tâche. */
export function focusNearlyOver(state: AppState, now: number): boolean {
  return isRunning(state) && state.timer.mode === TimerMode.WORK && remainingSeconds(state, now) < state.settings.breakDuration * 60;
}

/** Heure (ms) de la prochaine question « toujours sur vos messages ? », ou null. */
function messagesCheckAt(state: AppState): number | null {
  const m = state.meeting;
  const minutes = state.settings.messagesCheckMinutes;
  if (m?.kind !== 'messages' || minutes === 0) return null;
  return Date.parse(m.checkedAt ?? m.startAt) + minutes * 60_000;
}

export function messagesCheckDue(state: AppState, now: number): boolean {
  const at = messagesCheckAt(state);
  return at !== null && now >= at;
}

/**
 * Tâches cochées à l'ouverture de la planification : le choix déjà fait aujourd'hui, sinon les tâches
 * prévues non terminées, celles arrivées à échéance et la tâche active.
 */
export function suggestedForDay(state: AppState, today: string): string[] {
  const planned = state.ui.dayPlannedOn === today;
  return state.tasks
    .filter((t) => !t.archived && t.status !== TaskStatus.DONE)
    .filter((t) =>
      planned
        ? t.plannedFor === today
        : (t.plannedFor && t.plannedFor <= today) || (t.dueDate && t.dueDate <= today) || t.id === state.timer.activeTaskId || (t.generation && t.generation.state !== 'running'),
    )
    .map((t) => t.id);
}

/** Tâches dont l'IA attend l'utilisateur, hors tâche active : bloquées puis à relire, la plus ancienne d'abord. */
export function waitingTasks(state: AppState): Task[] {
  const rank = (t: Task) => `${t.generation!.state === 'blocked' ? 0 : 1}${t.generation!.changedAt}`;
  return state.tasks
    .filter((t) => t.generation && t.generation.state !== 'running' && t.id !== state.timer.activeTaskId)
    .sort((a, b) => rank(a).localeCompare(rank(b)));
}

/**
 * Prochaine tâche : d'abord celles où l'IA attend l'utilisateur (quels que soient les filtres), sinon celle qui suit la tâche active
 * dans l'ordre affiché (groupes réunis, projet et journée filtrés). Les tâches en cours de génération sont sautées.
 * Revient au début en fin de liste ; undefined s'il n'y a pas d'autre tâche à faire.
 */
export function nextTask(state: AppState, now: number): Task | undefined {
  const [waiting] = waitingTasks(state);
  if (waiting) return waiting;
  const day = dayInView(state, now);
  const groups = new Map<string, Task[]>();
  for (const t of state.tasks) {
    if (t.archived || (state.ui.projectFilter && t.projectId !== state.ui.projectFilter)) continue;
    if (day && t.plannedFor !== day) continue;
    const key = groupKey(t) ?? `task:${t.id}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const ordered = [...groups.values()].flat();
  const index = ordered.findIndex((t) => t.id === state.timer.activeTaskId);
  return [...ordered.slice(index + 1), ...ordered.slice(0, Math.max(index, 0))].find(
    (t) => t.status !== TaskStatus.DONE && !t.generation,
  );
}

/** Construit l'URL de ticket ; n'accepte que http(s) pour éviter les URL javascript:. */
export function ticketUrl(settings: Settings, usId: string): string | null {
  const tpl = settings.ticketUrlTemplate.trim();
  if (!tpl || !tpl.includes('{id}')) return null;
  const url = tpl.replaceAll('{id}', encodeURIComponent(usId));
  return /^https?:\/\//i.test(url) ? url : null;
}

/** Découpe une session par jour local (une session qui passe minuit compte sur les deux jours). */
export function splitByDay(session: Pick<WorkSession, 'startTime' | 'endTime'>): [string, number][] {
  const start = Date.parse(session.startTime);
  const end = Date.parse(session.endTime);
  const parts: [string, number][] = [];
  let cursor = start;
  while (cursor < end) {
    const next = new Date(cursor);
    next.setHours(24, 0, 0, 0); // minuit suivant (heure locale)
    const sliceEnd = Math.min(end, next.getTime());
    parts.push([localDateKey(cursor), Math.round((sliceEnd - cursor) / 1000)]);
    cursor = sliceEnd;
  }
  return parts;
}

// --- Migration / validation de l'état persisté -------------------------------

const GROUP_TITLE_RE = /^\[(.+)-([^\]-]+)\]\s*(.+)$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;

type Raw = Record<string, any>;

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

function migrateGeneration(raw: Raw | undefined): Generation | undefined {
  if (!raw || !['running', 'blocked', 'review'].includes(raw.state)) return undefined;
  if (typeof raw.startedAt !== 'string' || Number.isNaN(Date.parse(raw.startedAt))) return undefined;
  const changedAt = typeof raw.changedAt === 'string' && !Number.isNaN(Date.parse(raw.changedAt)) ? raw.changedAt : raw.startedAt;
  return { state: raw.state, startedAt: raw.startedAt, changedAt };
}

function migrateTask(raw: Raw, projectIds: Set<string>): Task | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.title !== 'string') return null;
  const task: Task = {
    id: raw.id,
    title: raw.title,
    status: Object.values(TaskStatus).includes(raw.status) ? raw.status : TaskStatus.TODO,
    estimated: clampInt(raw.estimated, 1, 20, 1),
    completed_cycles: clampInt(raw.completed_cycles, 0, 999, 0),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    started_at: raw.started_at || undefined,
    finished_at: raw.finished_at || undefined,
    usId: raw.usId || undefined,
    templateName: raw.templateName || undefined,
    projectId: projectIds.has(raw.projectId) ? raw.projectId : undefined,
    dueDate: typeof raw.dueDate === 'string' && DAY_RE.test(raw.dueDate) ? raw.dueDate : undefined,
    plannedFor: typeof raw.plannedFor === 'string' && DAY_RE.test(raw.plannedFor) ? raw.plannedFor : undefined,
    generation: raw.status === TaskStatus.DONE ? undefined : migrateGeneration(raw.generation),
    archived: raw.archived === true || undefined,
  };
  // Ancien format : « [User Story-4587] Dev » stocké dans le titre.
  if (!task.usId) {
    const m = GROUP_TITLE_RE.exec(task.title);
    if (m) {
      task.templateName = m[1];
      task.usId = m[2];
      task.title = m[3];
    }
  }
  return task;
}

/** Valide un état écrit par le script de hooks. */
export function parseAiReport(raw: unknown): AiReport | null {
  const r = raw as Raw | null;
  if (!r || typeof r.id !== 'string' || !['running', 'blocked', 'review', 'ended'].includes(r.state)) return null;
  if (!Number.isFinite(r.at) || !Number.isFinite(r.promptAt)) return null;
  return { id: r.id, state: r.state, at: r.at, promptAt: r.promptAt, folder: String(r.folder ?? '?') };
}

function migrateAiLink(raw: Raw): AiLink[] {
  const report = parseAiReport(raw);
  if (!report || !['linked', 'pending', 'ignored', 'detached'].includes(raw.status)) return [];
  return [{ ...report, status: raw.status, taskId: typeof raw.taskId === 'string' ? raw.taskId : undefined }];
}

function migrateSession(raw: Raw): WorkSession | null {
  if (!raw || typeof raw.startTime !== 'string' || typeof raw.endTime !== 'string') return null;
  const duration = Math.round((Date.parse(raw.endTime) - Date.parse(raw.startTime)) / 1000);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const session: WorkSession = {
    id: typeof raw.id === 'string' ? raw.id : crypto.randomUUID(),
    kind: ['meeting', 'messages', 'break', 'ai'].includes(raw.kind) ? raw.kind : 'focus',
    taskId: raw.taskId || undefined,
    taskTitle: typeof raw.taskTitle === 'string' ? raw.taskTitle : '',
    usId: raw.usId || undefined,
    templateName: raw.templateName || undefined,
    projectId: raw.projectId || undefined,
    calendarEventId: raw.calendarEventId || undefined,
    startTime: raw.startTime,
    endTime: raw.endTime,
    duration,
    completedPomodoro: raw.completedPomodoro === true ? true : undefined,
  };
  if (!session.usId && session.kind === 'focus') {
    const m = GROUP_TITLE_RE.exec(session.taskTitle);
    if (m) {
      session.templateName = m[1];
      session.usId = m[2];
    }
  }
  return session;
}

/** Convertit n'importe quel état persisté (v1, v2, ou sauvegarde importée) en AppState valide. */
export function migrateState(raw: unknown): AppState {
  const base = createInitialState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Raw;

  const projects: Project[] = Array.isArray(r.projects)
    ? r.projects
        .filter((p: Raw) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .map((p: Raw) => ({ id: p.id, name: p.name, color: HEX_RE.test(p.color) ? p.color : PROJECT_COLORS[0] }))
    : [];
  const projectIds = new Set(projects.map((p) => p.id));

  const tasks = Array.isArray(r.tasks)
    ? r.tasks.map((t: Raw) => migrateTask(t, projectIds)).filter((t: Task | null): t is Task => !!t)
    : [];
  const templates: TaskTemplate[] =
    Array.isArray(r.templates) && r.templates.length > 0
      ? r.templates
          .filter((t: Raw) => t && typeof t.id === 'string')
          .map((t: Raw) => ({
            id: t.id,
            name: String(t.name ?? 'Modèle'),
            stages: Array.isArray(t.stages) ? t.stages.map(String) : [],
          }))
      : base.templates;

  const rawSessions = Array.isArray(r.sessions) ? r.sessions : Array.isArray(r.workSessions) ? r.workSessions : [];
  const sessions = rawSessions.map(migrateSession).filter((s: WorkSession | null): s is WorkSession => !!s);

  // v1 : meetingStats = { 'AAAA-MM-JJ': secondes } → sessions de réunion synthétiques (12:00).
  if (r.meetingStats && typeof r.meetingStats === 'object' && r.version !== 2) {
    for (const [date, secs] of Object.entries(r.meetingStats as Record<string, number>)) {
      const seconds = Math.round(Number(secs));
      if (!DAY_RE.test(date) || !(seconds > 0)) continue;
      const start = new Date(`${date}T12:00:00`);
      sessions.push({
        id: crypto.randomUUID(),
        kind: 'meeting',
        taskTitle: 'Réunion (importée)',
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + seconds * 1000).toISOString(),
        duration: seconds,
      });
    }
  }
  sessions.sort((a: WorkSession, b: WorkSession) => b.startTime.localeCompare(a.startTime));

  const rs: Raw = r.settings ?? r; // v1 : réglages à la racine
  const rc: Raw = rs.calendar ?? {};
  const D = DEFAULT_SETTINGS;
  const settings: Settings = {
    workDuration: clampInt(rs.workDuration, 1, 180, D.workDuration),
    breakDuration: clampInt(rs.breakDuration, 1, 60, D.breakDuration),
    longBreakEnabled: bool(rs.longBreakEnabled, D.longBreakEnabled),
    longBreakDuration: clampInt(rs.longBreakDuration, 1, 120, D.longBreakDuration),
    longBreakInterval: clampInt(rs.longBreakInterval, 2, 12, D.longBreakInterval),
    soundEnabled: bool(rs.soundEnabled, D.soundEnabled),
    soundId: (['bip', 'carillon', 'douce', 'cloche'] as SoundId[]).includes(rs.soundId) ? rs.soundId : D.soundId,
    volume: clampInt(rs.volume, 0, 100, D.volume),
    notificationsEnabled: rs.notificationsEnabled === true,
    ticketUrlTemplate: typeof rs.ticketUrlTemplate === 'string' ? rs.ticketUrlTemplate : '',
    dailyGoal: clampInt(rs.dailyGoal, 0, 30, D.dailyGoal),
    idleDetection: rs.idleDetection === true,
    idleMinutes: clampInt(rs.idleMinutes, 1, 60, D.idleMinutes),
    theme: (['system', 'dark', 'light'] as ThemeId[]).includes(rs.theme) ? rs.theme : D.theme,
    autoPip: rs.autoPip === true,
    closeToTray: bool(rs.closeToTray, D.closeToTray),
    globalShortcut: rs.globalShortcut === true,
    shortcuts: migrateShortcuts(rs.shortcuts),
    planReminder: bool(rs.planReminder, D.planReminder),
    planReminderTime: TIME_RE.test(rs.planReminderTime) ? rs.planReminderTime : D.planReminderTime,
    maxGenerations: clampInt(rs.maxGenerations, 0, 20, D.maxGenerations),
    messagesCheckMinutes: clampInt(rs.messagesCheckMinutes, 0, 120, D.messagesCheckMinutes),
    aiNotifications: bool(rs.aiNotifications, D.aiNotifications),
    calendar: {
      autoMeeting: bool(rc.autoMeeting, D.calendar.autoMeeting),
      onlyAccepted: bool(rc.onlyAccepted, D.calendar.onlyAccepted),
      requireAttendees: bool(rc.requireAttendees, D.calendar.requireAttendees),
    },
  };

  const taskIds = new Set(tasks.map((t: Task) => t.id));
  let timer = base.timer;
  if (r.version === 2 && r.timer) {
    const t = r.timer as Raw;
    const mode = Object.values(TimerMode).includes(t.mode) ? (t.mode as TimerMode) : TimerMode.WORK;
    timer = {
      mode,
      endAt: typeof t.endAt === 'number' ? t.endAt : null,
      timeLeft: clampInt(t.timeLeft, 0, 24 * 3600, phaseSeconds(settings, mode)),
      cyclesSinceLongBreak: clampInt(t.cyclesSinceLongBreak, 0, 99, 0),
      activeTaskId: taskIds.has(t.activeTaskId) ? t.activeTaskId : null,
      sessionStart: typeof t.sessionStart === 'string' ? t.sessionStart : null,
      sessionTaskId: taskIds.has(t.sessionTaskId) ? t.sessionTaskId : null,
    };
  } else {
    // v1 : on ne relance jamais un ancien timer et on repart d'une phase complète
    // (le temps restant enregistré n'est plus fiable).
    const mode = r.mode === TimerMode.BREAK ? TimerMode.BREAK : TimerMode.WORK;
    timer = {
      ...base.timer,
      mode,
      timeLeft: phaseSeconds(settings, mode),
      activeTaskId: taskIds.has(r.activeTaskId) ? r.activeTaskId : null,
    };
  }
  // Une seule tâche « en cours » : la tâche active.
  for (const t of tasks) {
    if (t.status === TaskStatus.IN_PROGRESS && t.id !== timer.activeTaskId) t.status = TaskStatus.TODO;
  }

  let meeting: MeetingState | null = null;
  if (r.meeting && typeof r.meeting.startAt === 'string') {
    const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : undefined);
    meeting = {
      kind: r.meeting.kind === 'messages' ? 'messages' : 'meeting',
      startAt: r.meeting.startAt,
      checkedAt: date(r.meeting.checkedAt),
      askedAt: date(r.meeting.askedAt),
      label: String(r.meeting.label ?? ''),
      eventId: typeof r.meeting.eventId === 'string' ? r.meeting.eventId : undefined,
      endAt: typeof r.meeting.endAt === 'string' ? r.meeting.endAt : undefined,
    };
  }

  const ui = r.ui ?? r;
  const selectedTemplateId = templates.some((t) => t.id === r.selectedTemplateId)
    ? r.selectedTemplateId
    : templates[0].id;

  return {
    version: 2,
    tasks,
    projects,
    templates,
    selectedTemplateId,
    sessions,
    settings,
    timer,
    meeting,
    aiLinks: Array.isArray(r.aiLinks) ? r.aiLinks.flatMap(migrateAiLink).slice(-MAX_AI_LINKS) : [],
    dismissedEventIds: Array.isArray(r.dismissedEventIds) ? r.dismissedEventIds.map(String).slice(-MAX_DISMISSED) : [],
    ui: {
      hideCompleted: ui.hideCompleted === true,
      isCompact: ui.isCompact === true,
      collapsedGroups: Array.isArray(ui.collapsedGroups) ? ui.collapsedGroups.map(String) : [],
      projectFilter: projectIds.has(ui.projectFilter) ? ui.projectFilter : null,
      dayPlannedOn: typeof ui.dayPlannedOn === 'string' && DAY_RE.test(ui.dayPlannedOn) ? ui.dayPlannedOn : null,
      planRemindedOn: typeof ui.planRemindedOn === 'string' && DAY_RE.test(ui.planRemindedOn) ? ui.planRemindedOn : null,
      todayOnly: ui.todayOnly === true,
    },
  };
}

// --- Reducer ----------------------------------------------------------------

type TaskPatch = Partial<Pick<Task, 'title' | 'estimated'>> & { projectId?: string | null; dueDate?: string | null; plannedFor?: string | null };

export type Action =
  | { type: 'LOAD'; state: AppState }
  | { type: 'TIMER_START'; now: number }
  | { type: 'TIMER_PAUSE'; now: number }
  | { type: 'TIMER_RESET'; now: number }
  | { type: 'TIMER_SKIP'; now: number }
  | { type: 'TIMER_COMPLETE'; now: number }
  | { type: 'FOCUS_START'; now: number }
  | { type: 'START_PHASE_NOW'; now: number }
  | { type: 'PROMPT_TASK_DONE'; taskId: string; now: number }
  | { type: 'MEETING_START'; now: number; label: string; kind?: MeetingState['kind']; eventId?: string; endAt?: string }
  | { type: 'MEETING_STOP'; now: number; dismiss?: boolean }
  | { type: 'MEETING_CANCEL'; dismiss?: boolean }
  | { type: 'MEETING_LABEL'; label: string }
  | { type: 'MESSAGES_ASK'; now: number }
  | { type: 'MESSAGES_CONTINUE'; now: number }
  | { type: 'IDLE_DISCARD'; idleStart: number; now: number }
  | { type: 'TASK_ADD'; title: string; estimated: number; now: number; projectId?: string; dueDate?: string }
  | { type: 'TASK_ADD_GROUP'; usId: string; now: number; projectId?: string }
  | { type: 'TASK_UPDATE'; id: string; patch: TaskPatch }
  | { type: 'TASK_DELETE'; id: string; now: number }
  | { type: 'TASK_RESTORE'; task: Task; index: number }
  | { type: 'TASK_TOGGLE_DONE'; id: string; now: number }
  | { type: 'TASK_SELECT'; id: string; now: number }
  | { type: 'TASK_NEXT'; now: number }
  | { type: 'TASK_DELEGATE'; now: number }
  | { type: 'GENERATION_SET'; id: string; state: GenerationState | null; now: number }
  | { type: 'GENERATION_REVIEW'; id: string; now: number }
  | { type: 'AI_SYNC'; reports: AiReport[]; now: number }
  | { type: 'AI_LINK'; sessionId: string; taskId: string | null; now: number }
  | { type: 'DAY_PLAN'; day: string; taskIds: string[] }
  | { type: 'TASK_MOVE'; fromId: string; toId: string }
  | { type: 'TASKS_ARCHIVE_DONE'; beforeDay: string }
  | { type: 'TASK_UNARCHIVE'; id: string }
  | { type: 'PROJECT_ADD'; name: string }
  | { type: 'PROJECT_UPDATE'; id: string; patch: Partial<Omit<Project, 'id'>> }
  | { type: 'PROJECT_DELETE'; id: string }
  | { type: 'TEMPLATE_ADD' }
  | { type: 'TEMPLATE_UPDATE'; id: string; patch: Partial<Omit<TaskTemplate, 'id'>> }
  | { type: 'TEMPLATE_DELETE'; id: string }
  | { type: 'TEMPLATE_SELECT'; id: string }
  | { type: 'SESSION_ADD'; session: WorkSession }
  | { type: 'SESSION_UPDATE'; session: WorkSession }
  | { type: 'SESSION_DELETE'; id: string }
  | { type: 'SETTINGS_UPDATE'; patch: Partial<Settings> }
  | { type: 'PLAN_REMINDER_SET'; now: number; enabled?: boolean; time?: string }
  | { type: 'UI_UPDATE'; patch: Partial<AppState['ui']> }
  | { type: 'GROUP_TOGGLE'; key: string };

const iso = (ms: number) => new Date(ms).toISOString();
const byStartDesc = (a: WorkSession, b: WorkSession) => b.startTime.localeCompare(a.startTime);

function focusSessionFor(task: Task, start: string, endMs: number, completedPomodoro: boolean): WorkSession {
  return {
    id: crypto.randomUUID(),
    kind: 'focus',
    taskId: task.id,
    taskTitle: taskLabel(task),
    usId: task.usId,
    templateName: task.templateName,
    projectId: task.projectId,
    startTime: start,
    endTime: iso(endMs),
    duration: Math.round((endMs - Date.parse(start)) / 1000),
    completedPomodoro: completedPomodoro || undefined,
  };
}

/** Clôture la session de la phase en cours (focus ou pause) et l'ajoute à l'historique. */
function closePhaseSession(state: AppState, endMs: number, completedPomodoro = false): AppState {
  const { sessionStart, sessionTaskId, mode } = state.timer;
  const cleared = { ...state, timer: { ...state.timer, sessionStart: null, sessionTaskId: null } };
  if (!sessionStart) return cleared;
  const duration = Math.round((endMs - Date.parse(sessionStart)) / 1000);
  if (!(duration >= MIN_SESSION_SECONDS)) return cleared;

  let session: WorkSession | null = null;
  if (mode === TimerMode.WORK) {
    const task = state.tasks.find((t) => t.id === sessionTaskId);
    if (task) session = focusSessionFor(task, sessionStart, endMs, completedPomodoro);
  } else {
    session = {
      id: crypto.randomUUID(),
      kind: 'break',
      taskTitle: mode === TimerMode.LONG_BREAK ? 'Pause longue' : 'Pause',
      startTime: sessionStart,
      endTime: iso(endMs),
      duration,
    };
  }
  return session ? { ...cleared, sessions: [session, ...state.sessions] } : cleared;
}

/** Enregistre le temps de génération écoulé si l'IA travaillait ; le temps bloqué ou à relire ne compte pas. */
function recordGeneration(state: AppState, id: string, now: number): AppState {
  const task = state.tasks.find((t) => t.id === id);
  if (task?.generation?.state !== 'running') return state;
  const session: WorkSession = { ...focusSessionFor(task, task.generation.changedAt, now, false), kind: 'ai' };
  if (session.duration < MIN_SESSION_SECONDS) return state;
  return { ...state, sessions: [session, ...state.sessions].sort(byStartDesc) };
}

/** Met le timer en pause (en enregistrant la session partielle). */
function pauseTimer(state: AppState, now: number, completedPomodoro = false): AppState {
  if (!isRunning(state)) return state;
  const left = remainingSeconds(state, now);
  const s = closePhaseSession(state, now, completedPomodoro);
  return { ...s, timer: { ...s.timer, endAt: null, timeLeft: left } };
}

function startTimer(state: AppState, now: number): AppState {
  if (isRunning(state) || state.meeting) return state;
  const timer = { ...state.timer, endAt: now + state.timer.timeLeft * 1000, sessionStart: iso(now), sessionTaskId: null as string | null };
  if (timer.mode === TimerMode.WORK) {
    const task = activeTask(state);
    if (!task || task.status === TaskStatus.DONE) return state;
    timer.sessionTaskId = task.id;
  }
  return { ...state, timer };
}

function setPhase(state: AppState, mode: TimerMode): AppState {
  return {
    ...state,
    timer: { ...state.timer, mode, endAt: null, timeLeft: phaseSeconds(state.settings, mode), sessionStart: null, sessionTaskId: null },
  };
}

function updateTask(state: AppState, id: string, fn: (t: Task) => Task): AppState {
  return { ...state, tasks: state.tasks.map((t) => (t.id === id ? fn(t) : t)) };
}

/** Enregistre une session. Une tâche n'a qu'une session : la précédente est détachée. */
function setAiLink(state: AppState, link: AiLink): AppState {
  const others = state.aiLinks
    .filter((l) => l.id !== link.id)
    .map((l) => (link.status === 'linked' && l.taskId === link.taskId ? { ...l, status: 'detached' as const, taskId: undefined } : l));
  return { ...state, aiLinks: [...others, link].slice(-MAX_AI_LINKS) };
}

/** Tâche d'une nouvelle session : celle confiée à l'IA à l'instant, sinon la tâche active, si aucune session n'y travaille. */
function taskForNewSession(state: AppState, now: number): Task | undefined {
  const free = (t: Task) =>
    !state.aiLinks.some((l) => l.status === 'linked' && l.taskId === t.id && (l.state === 'running' || l.state === 'blocked'));
  const [delegated] = state.tasks
    .filter((t) => t.generation?.state === 'running' && now - Date.parse(t.generation.changedAt) <= AI_DELEGATED_MS && free(t))
    .sort((a, b) => b.generation!.changedAt.localeCompare(a.generation!.changedAt));
  if (delegated) return delegated;
  const active = activeTask(state);
  return active && active.status !== TaskStatus.DONE && free(active) ? active : undefined;
}

/** Reporte l'état d'une session sur sa tâche. */
function applyAiState(state: AppState, taskId: string, ai: AiReport['state'], now: number): AppState {
  if (ai !== 'ended') return reducer(state, { type: 'GENERATION_SET', id: taskId, state: ai, now });
  // Session fermée : il ne reste qu'à relire, sauf si le suivi est déjà terminé.
  const generation = state.tasks.find((t) => t.id === taskId)?.generation;
  return generation ? reducer(state, { type: 'GENERATION_SET', id: taskId, state: 'review', now }) : state;
}

function syncAiSession(state: AppState, report: AiReport, now: number): AppState {
  const link = state.aiLinks.find((l) => l.id === report.id);
  if (link ? report.at <= link.at : report.state === 'ended') return state;

  const taskOpen = state.tasks.some((t) => t.id === link?.taskId && t.status !== TaskStatus.DONE);
  let status = link?.status ?? 'detached';
  let taskId = link?.taskId;
  if (status === 'linked' && !taskOpen) status = 'detached';
  const prompted = !link || report.promptAt > link.promptAt;
  if (status === 'detached' && prompted && report.state !== 'ended' && now - report.at <= AI_STALE_MS) {
    taskId = now - report.promptAt <= AI_PROMPT_FRESH_MS ? taskForNewSession(state, now)?.id : undefined;
    status = taskId ? 'linked' : 'pending';
  }
  if (status === 'pending' && report.state === 'ended') status = 'detached';
  const s = setAiLink(state, { ...report, status, taskId: status === 'linked' ? taskId : undefined });
  return status === 'linked' ? applyAiState(s, taskId!, report.state, Math.min(report.at, now)) : s;
}

/** Rend une tâche active ; si l'IA avait fini, la relecture commence et le suivi s'arrête. */
function selectNext(state: AppState, next: Task, now: number): AppState {
  return reducer(state, { type: next.generation?.state === 'review' ? 'GENERATION_REVIEW' : 'TASK_SELECT', id: next.id, now });
}

/** Reprend sur `next` le focus qui tournait dans `before`, avec la même heure de fin, sans arrondi. */
function continueOn(before: AppState, state: AppState, next: Task, now: number): AppState {
  let s = selectNext(state, next, now);
  if (isRunning(before) && !isRunning(s)) {
    s = startTimer(s, now);
    s = { ...s, timer: { ...s.timer, endAt: before.timer.endAt } };
  }
  return s;
}

/** Compte le Pomodoro dans la série et prépare la pause, courte ou longue. */
function enterBreak(state: AppState): AppState {
  const cycles = state.timer.cyclesSinceLongBreak + 1;
  const long = state.settings.longBreakEnabled && cycles >= state.settings.longBreakInterval;
  const s = setPhase(state, long ? TimerMode.LONG_BREAK : TimerMode.BREAK);
  return { ...s, timer: { ...s.timer, cyclesSinceLongBreak: long ? 0 : cycles } };
}

/** Marque une tâche comme terminée ; si elle était en focus, enregistre la session et compte le Pomodoro entamé. */
function finishTask(state: AppState, id: string, now: number, completedPomodoro = false): AppState {
  let s = recordGeneration(state, id, now);
  let extraCycle = 0;
  if (s.timer.activeTaskId === id) {
    if (isRunning(s) && s.timer.mode === TimerMode.WORK) {
      extraCycle = 1;
      s = pauseTimer(s, now, completedPomodoro);
    }
    s = { ...s, timer: { ...s.timer, activeTaskId: null } };
  }
  return updateTask(s, id, (t) => ({
    ...t,
    status: TaskStatus.DONE,
    completed_cycles: t.completed_cycles + extraCycle,
    finished_at: iso(now),
    generation: undefined,
  }));
}

/**
 * Termine la tâche active et passe à `next`. Le focus en cours continue, sauf s'il touche à sa fin :
 * le Pomodoro est alors compté pour la tâche terminée et la pause démarre.
 */
function finishAndContinue(state: AppState, id: string, next: Task | undefined, now: number): AppState {
  const early = focusNearlyOver(state, now);
  const s = finishTask(state, id, now, early);
  if (early) return startTimer(enterBreak(next ? selectNext(s, next, now) : s), now);
  return next ? continueOn(state, s, next, now) : s;
}

function dismiss(state: AppState, eventId?: string): AppState {
  if (!eventId || state.dismissedEventIds.includes(eventId)) return state;
  return { ...state, dismissedEventIds: [...state.dismissedEventIds, eventId].slice(-MAX_DISMISSED) };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'LOAD':
      return action.state;

    case 'TIMER_START':
      return startTimer(state, action.now);

    case 'TIMER_PAUSE':
      return pauseTimer(state, action.now);

    case 'TIMER_RESET': {
      const s = pauseTimer(state, action.now);
      return { ...s, timer: { ...s.timer, timeLeft: phaseSeconds(s.settings, s.timer.mode) } };
    }

    case 'TIMER_SKIP': {
      const s = pauseTimer(state, action.now);
      return setPhase(s, s.timer.mode === TimerMode.WORK ? TimerMode.BREAK : TimerMode.WORK);
    }

    case 'FOCUS_START': {
      // Lance un focus depuis n'importe quelle phase : une pause en cours est écourtée et enregistrée.
      const task = activeTask(state);
      if (state.meeting || !task || task.status === TaskStatus.DONE) return state;
      if (state.timer.mode === TimerMode.WORK) return startTimer(state, action.now);
      return startTimer(setPhase(pauseTimer(state, action.now), TimerMode.WORK), action.now);
    }

    case 'TIMER_COMPLETE': {
      const { endAt, mode } = state.timer;
      if (endAt === null || action.now < endAt) return state;
      const overdue = action.now - endAt > OVERDUE_GRACE_MS;

      if (mode === TimerMode.WORK) {
        const taskId = state.timer.sessionTaskId ?? state.timer.activeTaskId;
        let s = closePhaseSession(state, endAt, true);
        if (taskId) s = updateTask(s, taskId, (t) => ({ ...t, completed_cycles: t.completed_cycles + 1 }));
        s = enterBreak(s);
        // Sans tâche active (supprimée entre-temps), la pause démarre directement ;
        // sinon l'UI affiche la question « tâche terminée ? » puis lance la pause.
        if (!taskId && !overdue) s = startTimer(s, action.now);
        return s;
      }

      let s = closePhaseSession(state, endAt);
      s = setPhase(s, TimerMode.WORK);
      if (!overdue) s = startTimer(s, action.now); // ne démarre que si une tâche valide est active
      return s;
    }

    case 'START_PHASE_NOW':
      return startTimer(state, action.now);

    case 'PROMPT_TASK_DONE': {
      // Le cycle a déjà été compté à la fin du Pomodoro : on ne fait que clore la tâche.
      let s = updateTask(recordGeneration(state, action.taskId, action.now), action.taskId, (t) => ({
        ...t,
        status: TaskStatus.DONE,
        finished_at: iso(action.now),
        generation: undefined,
      }));
      if (s.timer.activeTaskId === action.taskId) {
        s = { ...s, timer: { ...s.timer, activeTaskId: null } };
        const [waiting] = waitingTasks(s);
        if (waiting) s = selectNext(s, waiting, action.now);
      }
      return startTimer(s, action.now);
    }

    case 'MEETING_START': {
      const kind = action.kind ?? 'meeting';
      if (state.meeting?.kind === kind) return state;
      // Passage direct de la messagerie à une réunion, ou l'inverse : l'activité en cours est enregistrée.
      const s = pauseTimer(reducer(state, { type: 'MEETING_STOP', now: action.now }), action.now);
      return {
        ...s,
        meeting: { kind, startAt: iso(action.now), label: action.label, eventId: action.eventId, endAt: action.endAt },
      };
    }

    case 'MEETING_STOP': {
      const m = state.meeting;
      if (!m) return state;
      const duration = Math.round((action.now - Date.parse(m.startAt)) / 1000);
      const sessions =
        duration >= MIN_SESSION_SECONDS
          ? [
              {
                id: crypto.randomUUID(),
                kind: m.kind,
                taskTitle: m.label.trim() || (m.kind === 'messages' ? 'Messagerie' : 'Réunion'),
                calendarEventId: m.eventId,
                startTime: m.startAt,
                endTime: iso(action.now),
                duration,
              },
              ...state.sessions,
            ]
          : state.sessions;
      const s = { ...state, meeting: null, sessions };
      return action.dismiss ? dismiss(s, m.eventId) : s;
    }

    case 'MEETING_CANCEL': {
      if (!state.meeting) return state;
      const s = { ...state, meeting: null };
      return action.dismiss ? dismiss(s, state.meeting.eventId) : s;
    }

    case 'MEETING_LABEL':
      return state.meeting ? { ...state, meeting: { ...state.meeting, label: action.label } } : state;

    case 'MESSAGES_ASK': {
      // Sans réponse, la question est reposée après le même délai, mais garde sa première heure.
      const due = messagesCheckAt(state);
      if (due === null || action.now < due) return state;
      const meeting = state.meeting!;
      return { ...state, meeting: { ...meeting, askedAt: meeting.askedAt ?? iso(due), checkedAt: iso(action.now) } };
    }

    case 'MESSAGES_CONTINUE':
      return state.meeting?.kind === 'messages'
        ? { ...state, meeting: { ...state.meeting, askedAt: undefined, checkedAt: iso(action.now) } }
        : state;

    case 'IDLE_DISCARD': {
      // Retire la période d'absence [idleStart, now] des sessions de focus.
      const { idleStart, now } = action;
      let s = state;
      if (isRunning(s) && s.timer.mode === TimerMode.WORK && s.timer.sessionStart) {
        const sessionStartMs = Date.parse(s.timer.sessionStart);
        const left = Math.max(0, Math.ceil((s.timer.endAt! - Math.max(idleStart, sessionStartMs)) / 1000));
        s = closePhaseSession(s, Math.max(idleStart, sessionStartMs));
        s = { ...s, timer: { ...s.timer, endAt: null, timeLeft: left } };
      }
      const sessions = s.sessions.flatMap((x) => {
        if (x.kind !== 'focus') return [x];
        const st = Date.parse(x.startTime);
        const en = Date.parse(x.endTime);
        if (en <= idleStart || st >= now) return [x];
        if (st >= idleStart) return []; // entièrement pendant l'absence
        const duration = Math.round((idleStart - st) / 1000);
        if (duration < MIN_SESSION_SECONDS) return [];
        return [{ ...x, endTime: iso(idleStart), duration, completedPomodoro: undefined }];
      });
      return { ...s, sessions };
    }

    case 'TASK_ADD': {
      const title = action.title.trim();
      if (!title) return state;
      const task: Task = {
        id: crypto.randomUUID(),
        title,
        status: TaskStatus.TODO,
        estimated: Math.min(20, Math.max(1, Math.round(action.estimated) || 1)),
        completed_cycles: 0,
        created_at: iso(action.now),
        projectId: state.projects.some((p) => p.id === action.projectId) ? action.projectId : undefined,
        dueDate: action.dueDate && DAY_RE.test(action.dueDate) ? action.dueDate : undefined,
        plannedFor: dayInView(state, action.now), // sinon la tâche ajoutée serait invisible
      };
      return { ...state, tasks: [task, ...state.tasks] };
    }

    case 'TASK_ADD_GROUP': {
      const usId = action.usId.trim();
      if (!usId) return state;
      const template = state.templates.find((t) => t.id === state.selectedTemplateId) ?? state.templates[0];
      if (!template || template.stages.length === 0) return state;
      const created = iso(action.now);
      const projectId = state.projects.some((p) => p.id === action.projectId) ? action.projectId : undefined;
      const newTasks: Task[] = template.stages.map((stage) => ({
        id: crypto.randomUUID(),
        title: stage,
        status: TaskStatus.TODO,
        estimated: 1,
        completed_cycles: 0,
        created_at: created,
        usId,
        templateName: template.name,
        projectId,
        plannedFor: dayInView(state, action.now),
      }));
      return { ...state, tasks: [...newTasks, ...state.tasks] };
    }

    case 'TASK_UPDATE': {
      const { title, estimated, projectId, dueDate, plannedFor } = action.patch;
      return updateTask(state, action.id, (t) => {
        const next = { ...t };
        if (title !== undefined && title.trim()) next.title = title.trim();
        if (estimated !== undefined) next.estimated = Math.min(20, Math.max(1, Math.round(estimated)));
        if (projectId !== undefined) {
          next.projectId = projectId && state.projects.some((p) => p.id === projectId) ? projectId : undefined;
        }
        if (dueDate !== undefined) next.dueDate = dueDate && DAY_RE.test(dueDate) ? dueDate : undefined;
        if (plannedFor !== undefined) next.plannedFor = plannedFor && DAY_RE.test(plannedFor) ? plannedFor : undefined;
        return next;
      });
    }

    case 'TASK_DELETE': {
      let s = state;
      if (s.timer.activeTaskId === action.id) {
        if (s.timer.mode === TimerMode.WORK) s = pauseTimer(s, action.now);
        s = { ...s, timer: { ...s.timer, activeTaskId: null } };
      }
      return { ...s, tasks: s.tasks.filter((t) => t.id !== action.id) };
    }

    case 'TASK_RESTORE': {
      if (state.tasks.some((t) => t.id === action.task.id)) return state;
      const tasks = [...state.tasks];
      const restored =
        action.task.status === TaskStatus.IN_PROGRESS ? { ...action.task, status: TaskStatus.TODO } : action.task;
      tasks.splice(Math.min(action.index, tasks.length), 0, restored);
      return { ...state, tasks };
    }

    case 'TASK_TOGGLE_DONE': {
      const task = state.tasks.find((t) => t.id === action.id);
      if (!task) return state;
      if (task.status === TaskStatus.DONE) {
        return updateTask(state, task.id, (t) => ({ ...t, status: TaskStatus.TODO, finished_at: undefined, archived: undefined }));
      }
      // Si l'IA attend sur une autre tâche, on y passe directement.
      const [waiting] = waitingTasks(state);
      return state.timer.activeTaskId === task.id && waiting
        ? finishAndContinue(state, task.id, waiting, action.now)
        : finishTask(state, task.id, action.now);
    }

    case 'TASK_SELECT': {
      const task = state.tasks.find((t) => t.id === action.id);
      if (!task || task.status === TaskStatus.DONE || task.archived || state.timer.activeTaskId === task.id) return state;
      let s = state;
      // Changement de tâche pendant un focus : on clôt la session de l'ancienne tâche.
      const switching = isRunning(s) && s.timer.mode === TimerMode.WORK;
      if (switching) s = closePhaseSession(s, action.now);
      return {
        ...s,
        timer: {
          ...s.timer,
          activeTaskId: task.id,
          ...(switching ? { sessionStart: iso(action.now), sessionTaskId: task.id } : {}),
        },
        tasks: s.tasks.map((t) => {
          if (t.id === task.id) {
            return { ...t, status: TaskStatus.IN_PROGRESS, started_at: t.started_at ?? iso(action.now) };
          }
          return t.status === TaskStatus.IN_PROGRESS ? { ...t, status: TaskStatus.TODO } : t;
        }),
      };
    }

    case 'TASK_NEXT': {
      const task = activeTask(state);
      const next = nextTask(state, action.now);
      if (task && task.status !== TaskStatus.DONE) return finishAndContinue(state, task.id, next, action.now);
      return next ? continueOn(state, state, next, action.now) : state;
    }

    case 'TASK_DELEGATE': {
      // Confie (ou renvoie) la tâche active à l'IA et lance le focus sur la suivante ; une pause en cours continue.
      const task = activeTask(state);
      if (!task || task.status === TaskStatus.DONE) return state;
      const next = nextTask(state, action.now);
      const s = reducer(state, { type: 'GENERATION_SET', id: task.id, state: 'running', now: action.now });
      if (!next) return s;
      const moved = selectNext(s, next, action.now);
      return moved.timer.mode === TimerMode.WORK ? startTimer(moved, action.now) : moved;
    }

    case 'GENERATION_SET': {
      const task = state.tasks.find((t) => t.id === action.id);
      if (!task || task.status === TaskStatus.DONE || task.generation?.state === action.state) return state;
      const recorded = recordGeneration(state, task.id, action.now);
      if (action.state === null) {
        // Suivi refusé : les prochains événements de la session ne doivent pas le relancer.
        const aiLinks = recorded.aiLinks.map((l) =>
          l.status === 'linked' && l.taskId === task.id ? { ...l, status: 'ignored' as const, taskId: undefined } : l,
        );
        return updateTask({ ...recorded, aiLinks }, task.id, (t) => ({ ...t, generation: undefined }));
      }
      const { state: generationState } = action;
      return updateTask(recorded, task.id, (t) => {
        const now = iso(action.now);
        // Une génération débloquée continue ; relancée après relecture, elle repart de zéro.
        const continued = t.generation && t.generation.state !== 'review' ? t.generation.startedAt : undefined;
        const startedAt = generationState === 'running' ? (continued ?? now) : (t.generation?.startedAt ?? now);
        // L'IA attend l'utilisateur : la tâche rejoint sa journée, sinon elle resterait invisible.
        const today = localDateKey(action.now);
        const plannedFor = generationState !== 'running' && state.ui.dayPlannedOn === today ? today : t.plannedFor;
        return { ...t, plannedFor, generation: { state: generationState, startedAt, changedAt: now } };
      });
    }

    case 'AI_SYNC':
      return [...action.reports].sort((a, b) => a.promptAt - b.promptAt).reduce((s, r) => syncAiSession(s, r, action.now), state);

    case 'AI_LINK': {
      const link = state.aiLinks.find((l) => l.id === action.sessionId);
      const task = state.tasks.find((t) => t.id === action.taskId && t.status !== TaskStatus.DONE);
      if (!link || (action.taskId !== null && !task) || (link.status === 'linked' && link.taskId === task?.id)) return state;
      // Mauvais rattachement corrigé : la génération en cours change de tâche, sans temps compté sur l'ancienne.
      const s = link.status === 'linked' ? updateTask(state, link.taskId!, (t) => ({ ...t, generation: undefined })) : state;
      if (!task) return setAiLink(s, { ...link, status: 'ignored', taskId: undefined });
      return applyAiState(setAiLink(s, { ...link, status: 'linked', taskId: task.id }), task.id, link.state, Math.min(link.at, action.now));
    }

    case 'GENERATION_REVIEW': {
      // La relecture est du travail : la tâche devient active et le focus en cours lui est attribué.
      const s = reducer(state, { type: 'TASK_SELECT', id: action.id, now: action.now });
      return updateTask(recordGeneration(s, action.id, action.now), action.id, (t) => ({ ...t, generation: undefined }));
    }

    case 'DAY_PLAN': {
      // Les tâches terminées gardent leur jour : elles restent visibles dans la journée.
      const chosen = new Set(action.taskIds);
      return {
        ...state,
        tasks: state.tasks.map((t) =>
          t.status === TaskStatus.DONE ? t : { ...t, plannedFor: chosen.has(t.id) ? action.day : undefined },
        ),
        ui: { ...state.ui, dayPlannedOn: action.day, todayOnly: true },
      };
    }

    case 'TASK_MOVE': {
      if (action.fromId === action.toId) return state;
      const from = state.tasks.findIndex((t) => t.id === action.fromId);
      const to = state.tasks.findIndex((t) => t.id === action.toId);
      if (from < 0 || to < 0) return state;
      const tasks = [...state.tasks];
      const [moved] = tasks.splice(from, 1);
      tasks.splice(to, 0, moved);
      return { ...state, tasks };
    }

    case 'TASKS_ARCHIVE_DONE':
      return {
        ...state,
        tasks: state.tasks.map((t) =>
          t.status === TaskStatus.DONE && t.finished_at && localDateKey(t.finished_at) < action.beforeDay
            ? { ...t, archived: true }
            : t,
        ),
      };

    case 'TASK_UNARCHIVE':
      return updateTask(state, action.id, (t) => ({ ...t, archived: undefined }));

    case 'PROJECT_ADD': {
      const name = action.name.trim();
      if (!name) return state;
      const color = PROJECT_COLORS[state.projects.length % PROJECT_COLORS.length];
      return { ...state, projects: [...state.projects, { id: crypto.randomUUID(), name, color }] };
    }

    case 'PROJECT_UPDATE': {
      const patch = { ...action.patch };
      if (patch.color !== undefined && !HEX_RE.test(patch.color)) delete patch.color;
      return { ...state, projects: state.projects.map((p) => (p.id === action.id ? { ...p, ...patch } : p)) };
    }

    case 'PROJECT_DELETE':
      return {
        ...state,
        projects: state.projects.filter((p) => p.id !== action.id),
        tasks: state.tasks.map((t) => (t.projectId === action.id ? { ...t, projectId: undefined } : t)),
        ui: state.ui.projectFilter === action.id ? { ...state.ui, projectFilter: null } : state.ui,
      };

    case 'TEMPLATE_ADD':
      return {
        ...state,
        templates: [...state.templates, { id: crypto.randomUUID(), name: 'Nouveau modèle', stages: ['Tâche 1'] }],
      };

    case 'TEMPLATE_UPDATE':
      return {
        ...state,
        templates: state.templates.map((t) => (t.id === action.id ? { ...t, ...action.patch } : t)),
      };

    case 'TEMPLATE_DELETE': {
      if (state.templates.length <= 1) return state;
      const templates = state.templates.filter((t) => t.id !== action.id);
      const selectedTemplateId =
        state.selectedTemplateId === action.id ? templates[0].id : state.selectedTemplateId;
      return { ...state, templates, selectedTemplateId };
    }

    case 'TEMPLATE_SELECT':
      return { ...state, selectedTemplateId: action.id };

    case 'SESSION_ADD':
      return { ...state, sessions: [action.session, ...state.sessions].sort(byStartDesc) };

    case 'SESSION_UPDATE':
      return {
        ...state,
        sessions: state.sessions.map((s) => (s.id === action.session.id ? action.session : s)).sort(byStartDesc),
      };

    case 'SESSION_DELETE':
      return { ...state, sessions: state.sessions.filter((s) => s.id !== action.id) };

    case 'SETTINGS_UPDATE': {
      const settings = { ...state.settings, ...action.patch };
      let timer = state.timer;
      // Si le timer est en pause au début d'une phase, on applique immédiatement la nouvelle durée.
      if (!isRunning(state) && state.timer.timeLeft === phaseSeconds(state.settings, state.timer.mode)) {
        timer = { ...timer, timeLeft: phaseSeconds(settings, timer.mode) };
      }
      return { ...state, settings, timer };
    }

    case 'PLAN_REMINDER_SET': {
      const planReminder = action.enabled ?? state.settings.planReminder;
      const planReminderTime = action.time && TIME_RE.test(action.time) ? action.time : state.settings.planReminderTime;
      // Heure déjà passée : on commence demain, plutôt que de notifier pendant le réglage.
      const planRemindedOn = formatTimeHM(iso(action.now)) >= planReminderTime ? localDateKey(action.now) : null;
      return { ...state, settings: { ...state.settings, planReminder, planReminderTime }, ui: { ...state.ui, planRemindedOn } };
    }

    case 'UI_UPDATE':
      return { ...state, ui: { ...state.ui, ...action.patch } };

    case 'GROUP_TOGGLE': {
      const collapsed = state.ui.collapsedGroups;
      const collapsedGroups = collapsed.includes(action.key)
        ? collapsed.filter((k) => k !== action.key)
        : [...collapsed, action.key];
      return { ...state, ui: { ...state.ui, collapsedGroups } };
    }

    default:
      return state;
  }
}

// --- Agrégations ------------------------------------------------------------

/** Secondes par type de session pour un jour donné (sessions découpées à minuit). */
export function dayTotals(sessions: WorkSession[], day: string) {
  const totals = { focus: 0, meeting: 0, messages: 0, break: 0, ai: 0 };
  for (const s of sessions) {
    for (const [d, secs] of splitByDay(s)) if (d === day) totals[s.kind] += secs;
  }
  return totals;
}

export function todayStats(state: AppState, now: number) {
  const today = localDateKey(now);
  const totals = dayTotals(state.sessions, today);
  const pomodoros = state.sessions.filter((s) => s.completedPomodoro && localDateKey(s.endTime) === today).length;
  const doneTasks = state.tasks.filter((t) => t.finished_at && localDateKey(t.finished_at) === today);
  const estimated = doneTasks.reduce((a, t) => a + t.estimated, 0);
  const actual = doneTasks.reduce((a, t) => a + t.completed_cycles, 0);
  return { ...totals, pomodoros, doneTasks, estimated, actual, goal: state.settings.dailyGoal };
}
