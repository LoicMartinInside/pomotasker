import type { Shortcuts } from './shortcuts';

export enum TaskStatus {
  TODO = 'TODO',
  IN_PROGRESS = 'IN_PROGRESS',
  DONE = 'DONE',
}

export enum TimerMode {
  WORK = 'WORK',
  BREAK = 'BREAK',
  LONG_BREAK = 'LONG_BREAK',
}

/** Génération confiée à une IA : en cours, bloquée (attend une réponse) ou à relire. */
export type GenerationState = 'running' | 'blocked' | 'review';

export interface Generation {
  state: GenerationState;
  startedAt: string;
  /** Dernier changement d'état. */
  changedAt: string;
}

export interface Task {
  id: string;
  /** Libellé de la tâche (pour une tâche de groupe : l'étape, ex. « Dev »). */
  title: string;
  status: TaskStatus;
  estimated: number;
  completed_cycles: number;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  /** Identifiant de User Story / ticket pour les tâches créées par groupe. */
  usId?: string;
  /** Nom du modèle utilisé pour créer le groupe (ex. « User Story »). */
  templateName?: string;
  projectId?: string;
  /** Échéance au format AAAA-MM-JJ. */
  dueDate?: string;
  /** Jour pour lequel la tâche a été choisie (AAAA-MM-JJ). */
  plannedFor?: string;
  /** Génération IA en cours ou à relire, indépendante de la tâche active. */
  generation?: Generation;
  archived?: boolean;
}

export interface Project {
  id: string;
  name: string;
  color: string; // hex
}

export interface TaskTemplate {
  id: string;
  name: string;
  stages: string[];
}

/** « ai » : temps de génération d'une IA, parallèle au temps de travail et jamais additionné avec lui. */
export type SessionKind = 'focus' | 'meeting' | 'messages' | 'break' | 'ai';

export interface WorkSession {
  id: string;
  kind: SessionKind;
  taskId?: string;
  /** Libellé figé au moment de la session (survit à la suppression de la tâche). */
  taskTitle: string;
  usId?: string;
  templateName?: string;
  projectId?: string;
  /** Événement Google Agenda à l'origine d'une réunion automatique. */
  calendarEventId?: string;
  startTime: string;
  endTime: string;
  /** Durée en secondes. */
  duration: number;
  /** true si la session correspond à un Pomodoro mené jusqu'au bout. */
  completedPomodoro?: boolean;
}

export type SoundId = 'bip' | 'carillon' | 'douce' | 'cloche';
export type ThemeId = 'system' | 'dark' | 'light';

export interface CalendarSettings {
  /** Bascule automatiquement en mode réunion pendant les événements de l'agenda. */
  autoMeeting: boolean;
  /** Ignore les événements non acceptés (refusés, en attente). */
  onlyAccepted: boolean;
  /** Ignore les événements sans autre participant (blocs perso, rappels). */
  requireAttendees: boolean;
}

export interface Settings {
  workDuration: number; // minutes
  breakDuration: number; // minutes
  longBreakEnabled: boolean;
  longBreakDuration: number; // minutes
  longBreakInterval: number; // nb de Pomodoros avant une pause longue
  soundEnabled: boolean;
  soundId: SoundId;
  volume: number; // 0–100
  notificationsEnabled: boolean;
  /** Modèle d'URL de ticket, ex. https://jira.exemple.fr/browse/{id} */
  ticketUrlTemplate: string;
  /** Objectif de Pomodoros complets par jour (0 = désactivé). */
  dailyGoal: number;
  idleDetection: boolean;
  idleMinutes: number;
  theme: ThemeId;
  /** Ouvre la mini-fenêtre au démarrage d'un focus. */
  autoPip: boolean;
  /** Fermer la fenêtre laisse l'application active dans la zone de notification. */
  closeToTray: boolean;
  /** Active les raccourcis « partout » (voir shortcuts.ts). */
  globalShortcut: boolean;
  shortcuts: Shortcuts;
  /** Notification quotidienne tant que la journée n'est pas planifiée. */
  planReminder: boolean;
  /** Heure locale du rappel, HH:MM. */
  planReminderTime: string;
  /** Générations IA simultanées au-delà desquelles un avertissement s'affiche (0 = aucun). */
  maxGenerations: number;
  /** Minutes de messagerie avant de demander si elle continue (0 = jamais). */
  messagesCheckMinutes: number;
  /** Notification quand une session Claude Code attend une réponse. */
  aiNotifications: boolean;
  calendar: CalendarSettings;
}

export interface TimerState {
  mode: TimerMode;
  /** Horodatage (ms) de fin de phase quand le timer tourne, sinon null. */
  endAt: number | null;
  /** Secondes restantes quand le timer est en pause. */
  timeLeft: number;
  cyclesSinceLongBreak: number;
  activeTaskId: string | null;
  /** Début de la phase en cours (focus ou pause), persisté pour survivre à un rechargement. */
  sessionStart: string | null;
  /** Tâche de la session de focus en cours (null pendant une pause). */
  sessionTaskId: string | null;
}

/** Activité hors tâches en cours : réunion, ou lecture des mails et messageries. */
export interface MeetingState {
  kind: 'meeting' | 'messages';
  startAt: string;
  /** Messagerie : dernière question ou réponse « toujours dessus ? ». */
  checkedAt?: string;
  /** Messagerie : heure de la première question restée sans réponse. */
  askedAt?: string;
  label: string;
  /** Renseignés quand la réunion a été démarrée depuis l'agenda. */
  eventId?: string;
  endAt?: string;
}

/** État d'une session Claude Code, écrit par hooks/claude_code.py. */
export interface AiReport {
  id: string;
  state: GenerationState | 'ended';
  /** Début de l'état (ms). */
  at: number;
  /** Dernier prompt envoyé (ms). */
  promptAt: number;
  /** Nom du dossier de travail. */
  folder: string;
}

/** Session Claude Code connue et sa tâche. */
export interface AiLink extends AiReport {
  /**
   * pending : à rattacher par l'utilisateur ; ignored : suivi refusé ;
   * detached : sans tâche, un nouveau prompt relance le rattachement.
   */
  status: 'linked' | 'pending' | 'ignored' | 'detached';
  taskId?: string;
}

export interface UiState {
  hideCompleted: boolean;
  isCompact: boolean;
  collapsedGroups: string[];
  projectFilter: string | null;
  /** Dernier jour planifié (AAAA-MM-JJ) : la planification est proposée quand il diffère d'aujourd'hui. */
  dayPlannedOn: string | null;
  /** Dernier jour où le rappel de planification a été traité (AAAA-MM-JJ). */
  planRemindedOn: string | null;
  /** N'affiche que les tâches choisies pour la journée (sans effet tant que le jour n'est pas planifié). */
  todayOnly: boolean;
}

export interface AppState {
  version: 2;
  tasks: Task[];
  projects: Project[];
  templates: TaskTemplate[];
  selectedTemplateId: string;
  sessions: WorkSession[];
  settings: Settings;
  timer: TimerState;
  meeting: MeetingState | null;
  /** Sessions Claude Code, la plus récente en dernier. */
  aiLinks: AiLink[];
  /** Événements d'agenda que l'utilisateur a écartés (ne pas redémarrer la réunion). */
  dismissedEventIds: string[];
  ui: UiState;
}

/** Événement d'agenda (intégration Google Agenda non reprise pour l'instant). */
export interface CalendarEvent {
  id: string;
  summary: string;
  start: string; // ISO
  end: string; // ISO
  responseStatus: 'accepted' | 'tentative' | 'declined' | 'needsAction' | 'organizer';
  attendeesCount: number;
  htmlLink?: string;
  meetLink?: string;
}
