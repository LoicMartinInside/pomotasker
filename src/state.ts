import {
  AppState,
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
import { formatTimeHM, localDateKey } from './utils/time';

/** Une session plus courte que ce seuil (en secondes) n'est pas enregistrée. */
export const MIN_SESSION_SECONDS = 10;
/** Au-delà de ce retard (rechargement tardif), on n'enchaîne pas automatiquement la phase suivante. */
export const OVERDUE_GRACE_MS = 60_000;
const MAX_DISMISSED = 200;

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
  planReminder: true,
  planReminderTime: '09:00',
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
        : (t.plannedFor && t.plannedFor <= today) || (t.dueDate && t.dueDate <= today) || t.id === state.timer.activeTaskId,
    )
    .map((t) => t.id);
}

/**
 * Tâche non terminée qui suit la tâche active, dans l'ordre affiché (groupes réunis, projet et journée filtrés).
 * Revient au début en fin de liste ; undefined s'il n'y a pas d'autre tâche à faire.
 */
export function nextTask(state: AppState, now: number): Task | undefined {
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
  return [...ordered.slice(index + 1), ...ordered.slice(0, Math.max(index, 0))].find((t) => t.status !== TaskStatus.DONE);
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

function migrateSession(raw: Raw): WorkSession | null {
  if (!raw || typeof raw.startTime !== 'string' || typeof raw.endTime !== 'string') return null;
  const duration = Math.round((Date.parse(raw.endTime) - Date.parse(raw.startTime)) / 1000);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const session: WorkSession = {
    id: typeof raw.id === 'string' ? raw.id : crypto.randomUUID(),
    kind: raw.kind === 'meeting' || raw.kind === 'break' ? raw.kind : 'focus',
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
    planReminder: bool(rs.planReminder, D.planReminder),
    planReminderTime: TIME_RE.test(rs.planReminderTime) ? rs.planReminderTime : D.planReminderTime,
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
    meeting = {
      startAt: r.meeting.startAt,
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
  | { type: 'MEETING_START'; now: number; label: string; eventId?: string; endAt?: string }
  | { type: 'MEETING_STOP'; now: number; dismiss?: boolean }
  | { type: 'MEETING_CANCEL'; dismiss?: boolean }
  | { type: 'MEETING_LABEL'; label: string }
  | { type: 'IDLE_DISCARD'; idleStart: number; now: number }
  | { type: 'TASK_ADD'; title: string; estimated: number; now: number; projectId?: string; dueDate?: string }
  | { type: 'TASK_ADD_GROUP'; usId: string; now: number; projectId?: string }
  | { type: 'TASK_UPDATE'; id: string; patch: TaskPatch }
  | { type: 'TASK_DELETE'; id: string; now: number }
  | { type: 'TASK_RESTORE'; task: Task; index: number }
  | { type: 'TASK_TOGGLE_DONE'; id: string; now: number }
  | { type: 'TASK_SELECT'; id: string; now: number }
  | { type: 'TASK_NEXT'; now: number }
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

/** Met le timer en pause (en enregistrant la session partielle). */
function pauseTimer(state: AppState, now: number): AppState {
  if (!isRunning(state)) return state;
  const left = remainingSeconds(state, now);
  const s = closePhaseSession(state, now);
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
        const cycles = s.timer.cyclesSinceLongBreak + 1;
        const long = s.settings.longBreakEnabled && cycles >= s.settings.longBreakInterval;
        s = setPhase(s, long ? TimerMode.LONG_BREAK : TimerMode.BREAK);
        s = { ...s, timer: { ...s.timer, cyclesSinceLongBreak: long ? 0 : cycles } };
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
      let s = updateTask(state, action.taskId, (t) => ({
        ...t,
        status: TaskStatus.DONE,
        finished_at: iso(action.now),
      }));
      if (s.timer.activeTaskId === action.taskId) s = { ...s, timer: { ...s.timer, activeTaskId: null } };
      return startTimer(s, action.now);
    }

    case 'MEETING_START': {
      if (state.meeting) return state;
      const s = pauseTimer(state, action.now);
      return {
        ...s,
        meeting: { startAt: iso(action.now), label: action.label, eventId: action.eventId, endAt: action.endAt },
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
                kind: 'meeting' as const,
                taskTitle: m.label.trim() || 'Réunion',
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
      let s = state;
      let extraCycle = 0;
      if (s.timer.activeTaskId === task.id) {
        if (isRunning(s) && s.timer.mode === TimerMode.WORK) {
          // Terminée en cours de focus : on enregistre la session et on compte le Pomodoro entamé.
          extraCycle = 1;
          s = pauseTimer(s, action.now);
        }
        s = { ...s, timer: { ...s.timer, activeTaskId: null } };
      }
      return updateTask(s, task.id, (t) => ({
        ...t,
        status: TaskStatus.DONE,
        completed_cycles: t.completed_cycles + extraCycle,
        finished_at: iso(action.now),
      }));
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
      // Termine la tâche active et sélectionne la suivante, sans interrompre un focus en cours.
      const task = activeTask(state);
      const next = nextTask(state, action.now);
      let s = state;
      if (task && task.status !== TaskStatus.DONE) s = reducer(s, { type: 'TASK_TOGGLE_DONE', id: task.id, now: action.now });
      if (!next) return s;
      s = reducer(s, { type: 'TASK_SELECT', id: next.id, now: action.now });
      if (isRunning(state) && !isRunning(s)) {
        s = startTimer(s, action.now);
        s = { ...s, timer: { ...s.timer, endAt: state.timer.endAt } }; // même heure de fin, sans arrondi
      }
      return s;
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
  const totals = { focus: 0, meeting: 0, break: 0 };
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
