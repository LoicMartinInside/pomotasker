// SPDX-License-Identifier: CC0-1.0

import { Fragment, lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Clock,
  Download,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Settings as SettingsIcon,
  Upload,
} from 'lucide-react';
import {
  activeTask as selectActiveTask,
  createInitialState,
  dayInView,
  focusNearlyOver,
  generationCounts,
  generationSummary,
  isRunning,
  messagesCheckDue,
  migrateState,
  nextGenerationState,
  nextTask,
  OVERDUE_GRACE_MS,
  parseAiReport,
  phaseSeconds,
  planReminderDue,
  reducer,
  remainingSeconds,
  taskLabel,
  todayStats,
  waitingTasks,
} from './state';
import { AiLink, MeetingState, Task, TaskStatus, TimerMode } from './types';
import { logError, MiniAction, native, sendToMini, subscribe } from './native';
import { comboFromEvent, formatCombo, globalBindings, SHORTCUT_ACTIONS, withShortcut } from './shortcuts';
import { usePersistence } from './hooks/usePersistence';
import { playSound, unlockAudio } from './utils/alerts';
import { exportCSV, exportJSON } from './utils/export';
import { formatClock, formatDuration, localDateKey } from './utils/time';
import { TimerCard, TimerView } from './components/TimerCard';
import type { MiniSnapshot } from './components/MiniApp';
import { Generations } from './components/Generations';
import { DayPlanner } from './components/DayPlanner';
import { SettingsPanel } from './components/SettingsPanel';
import { TaskForm } from './components/TaskForm';
import { TaskList } from './components/TaskList';
import { Timesheet } from './components/Timesheet';
import { CompletionPrompt, Toast, ToastData } from './components/Overlays';

// Recharts est volumineux : l'historique est chargé à la demande.
const Timeline = lazy(() => import('./components/Timeline').then((m) => ({ default: m.Timeline })));

const PROMPT_SECONDS = 10;
/** Délai avant de signaler une session bloquée : une réponse immédiate ne déclenche pas de notification. */
const AI_NOTICE_DELAY_MS = 6000;
/** Un blocage plus ancien (application fermée entre-temps) n'est plus signalé. */
const AI_NOTICE_MAX_MS = 60_000;
type Tab = 'tasks' | 'timeline' | 'timesheet';
const TABS: { id: Tab; label: string }[] = [
  { id: 'tasks', label: 'Tâches' },
  { id: 'timeline', label: 'Historique' },
  { id: 'timesheet', label: 'Feuille de temps' },
];

function useResolvedTheme(theme: 'system' | 'dark' | 'light') {
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, undefined, createInitialState);
  const { status, saveError, retryLoad, flush } = usePersistence(state, dispatch);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<Tab>('tasks');
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [prompt, setPrompt] = useState<{ taskId: string; deadline: number } | null>(null);
  const [capturingShortcut, setCapturingShortcut] = useState(false);
  const [planning, setPlanning] = useState(false);
  const closePlanner = useCallback(() => setPlanning(false), []);
  const taskInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const handledEndAt = useRef<number | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ready = status === 'ready';
  const running = isRunning(state);
  const remaining = remainingSeconds(state, now);
  const current = selectActiveTask(state);
  const { settings, timer, meeting } = state;
  const generations = generationCounts(state.tasks);
  const generationsText = generationSummary(generations);
  const meetingElapsed = meeting ? Math.max(0, Math.floor((now - Date.parse(meeting.startAt)) / 1000)) : null;
  const theme = useResolvedTheme(settings.theme);

  const showError = useCallback((message: string) => {
    setError(message);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => setError(null), 3500);
  }, []);
  const closeToast = useCallback(() => setToast(null), []);
  const signal = useCallback(
    (title: string, body: string) => {
      if (settings.soundEnabled) playSound(settings.soundId, settings.volume);
      if (settings.notificationsEnabled) void native.notify(title, body).catch(logError('Notification impossible'));
    },
    [settings.soundEnabled, settings.soundId, settings.volume, settings.notificationsEnabled],
  );

  // --- Thème ---
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // --- Horloge ---
  // L'intervalle rend l'affichage fluide ; l'horloge native prend le relais quand la fenêtre est masquée.
  const noticed = useRef(new Set<string>());
  const noticeKey = (l: AiLink) => `${l.id}:${l.at}`;
  const awaitingNotice = settings.aiNotifications
    ? state.aiLinks.filter(
        (l) => l.status === 'linked' && l.state === 'blocked' && now - l.at < AI_NOTICE_MAX_MS && !noticed.current.has(noticeKey(l)),
      )
    : [];
  const clockActive = running || !!meeting || !!prompt || awaitingNotice.length > 0;
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), clockActive ? 250 : 30_000);
    void native.setClockActive(clockActive).catch(logError('Horloge native indisponible'));
    return () => clearInterval(id);
  }, [clockActive]);
  useEffect(() => subscribe('app:tick', () => setNow(Date.now())), []);

  // --- Fin de phase (horodatage de fin : juste même en arrière-plan ou après rechargement) ---
  useEffect(() => {
    if (!ready || timer.endAt === null || now < timer.endAt) return;
    if (handledEndAt.current === timer.endAt) return;
    handledEndAt.current = timer.endAt;

    const t = Date.now();
    const overdue = t - timer.endAt > OVERDUE_GRACE_MS;
    const wasWork = timer.mode === TimerMode.WORK;
    const taskId = timer.sessionTaskId ?? timer.activeTaskId;
    const task = state.tasks.find((x) => x.id === taskId);
    dispatch({ type: 'TIMER_COMPLETE', now: t });

    if (!overdue) {
      signal(
        wasWork ? 'Pomodoro terminé' : 'Pause terminée',
        wasWork
          ? [task ? `« ${taskLabel(task)} » — place à la pause.` : 'Place à la pause.', generationsText && `Générations IA : ${generationsText}.`]
              .filter(Boolean)
              .join(' ')
          : 'On reprend le focus.',
      );
    }

    if (wasWork) {
      if (task && !overdue) setPrompt({ taskId: task.id, deadline: t + PROMPT_SECONDS * 1000 });
    } else {
      const active = state.tasks.find((x) => x.id === timer.activeTaskId);
      if (overdue) showError('La pause est terminée depuis un moment : relancez le focus quand vous êtes prêt.');
      else if (!active) showError('Sélectionnez une tâche pour reprendre le focus !');
      else if (active.status === TaskStatus.DONE) showError('La tâche sélectionnée est terminée. Sélectionnez-en une autre !');
    }
  }, [now, ready, timer, state.tasks, generationsText, signal, showError]);

  // Compte à rebours de la question « tâche terminée ? » → la pause démarre seule.
  const promptSecondsLeft = prompt ? Math.max(0, Math.ceil((prompt.deadline - now) / 1000)) : 0;
  useEffect(() => {
    if (prompt && now >= prompt.deadline) {
      setPrompt(null);
      dispatch({ type: 'START_PHASE_NOW', now: Date.now() });
    }
  }, [prompt, now]);

  // --- Sessions Claude Code (états écrits par hooks/claude_code.py) ---
  useEffect(() => {
    if (!ready) return;
    const sync = (raw: unknown[]) => {
      const reports = raw.map(parseAiReport).filter((r) => r !== null);
      if (reports.length > 0) dispatch({ type: 'AI_SYNC', reports, now: Date.now() });
    };
    const unsubscribe = subscribe<unknown[]>('app:ai-sessions', sync);
    native.aiSessions().then(sync, logError('Sessions Claude Code illisibles'));
    return unsubscribe;
  }, [ready]);
  useEffect(() => {
    for (const l of awaitingNotice) {
      if (now - l.at < AI_NOTICE_DELAY_MS) continue;
      noticed.current.add(noticeKey(l));
      const task = state.tasks.find((t) => t.id === l.taskId);
      if (task?.generation?.state !== 'blocked') continue;
      void native.notify('Claude attend votre réponse', `« ${taskLabel(task)} » (${l.folder})`).catch(logError('Notification impossible'));
    }
  });

  // --- Messagerie : toujours dessus ? ---
  const messagesDue = ready && messagesCheckDue(state, now);
  useEffect(() => {
    if (!messagesDue || !meeting) return;
    const t = Date.now();
    dispatch({ type: 'MESSAGES_ASK', now: t });
    if (settings.soundEnabled) playSound(settings.soundId, settings.volume);
    const elapsed = formatDuration((t - Date.parse(meeting.startAt)) / 1000);
    void native
      .notify('Toujours sur vos messages ?', `Vous y êtes depuis ${elapsed}. Répondez dans PomoTasker.`)
      .catch(logError('Notification impossible'));
    // Une notification par échéance : seul le passage à « due » compte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messagesDue]);

  // --- Rappel de planification ---
  const reminderDue = ready && planReminderDue(state, now);
  useEffect(() => {
    if (!reminderDue) return;
    dispatch({ type: 'UI_UPDATE', patch: { planRemindedOn: localDateKey() } });
    void native
      .notify('Planifiez votre journée', "Ouvrez PomoTasker pour choisir vos tâches d'aujourd'hui.")
      .catch(logError('Notification impossible'));
  }, [reminderDue]);

  // --- Titre de la fenêtre et infobulle de la zone de notification ---
  const statusText =
    meetingElapsed !== null
      ? `(${meeting?.kind === 'messages' ? 'Messagerie' : 'Réunion'} ${formatClock(meetingElapsed)}) PomoTasker`
      : running
        ? `(${formatClock(remaining)}) ${timer.mode !== TimerMode.WORK ? 'Pause' : current ? taskLabel(current) : 'Focus'}`
        : 'PomoTasker';
  useEffect(() => void native.setTrayStatus(statusText).catch(logError('Titre non mis à jour')), [statusText]);

  // --- Réglages appliqués côté système ---
  useEffect(() => {
    if (ready) void native.setCloseToTray(settings.closeToTray).catch(logError('Réglage de fermeture non appliqué'));
  }, [ready, settings.closeToTray]);
  // Suspendus pendant la saisie d'un raccourci : le système intercepterait la combinaison tapée.
  const bindingsJson = JSON.stringify(settings.globalShortcut && !capturingShortcut ? globalBindings(settings.shortcuts) : []);
  useEffect(() => {
    if (!ready) return;
    native
      .setGlobalShortcuts(JSON.parse(bindingsJson))
      .then((unavailable) => {
        if (unavailable.length === 0) return;
        const message = `Raccourci(s) indisponible(s), déjà utilisé(s) par une autre application : ${unavailable.map(formatCombo).join(', ')}.`;
        setToast({ id: Date.now(), message, tone: 'error' });
      })
      .catch((e) => {
        console.error(e);
        dispatch({ type: 'SETTINGS_UPDATE', patch: { globalShortcut: false } });
        setToast({ id: Date.now(), message: 'Raccourcis système indisponibles (déjà utilisés ou non pris en charge).', tone: 'error' });
      });
  }, [ready, bindingsJson]);

  // --- Actions ---

  const openMini = (forceOpen = false) =>
    native.toggleMini(forceOpen).catch((e) => {
      console.error(e);
      showError("Impossible d'ouvrir la mini-fenêtre.");
    });

  const runExport = async (action: Promise<boolean>) => {
    try {
      if (await action) setToast({ id: Date.now(), message: 'Export enregistré.' });
    } catch (e) {
      setToast({ id: Date.now(), message: `Export impossible : ${String(e)}`, tone: 'error' });
    }
  };

  const toggleTimer = (report: (message: string) => void = showError) => {
    if (meeting) return;
    if (running) return dispatch({ type: 'TIMER_PAUSE', now: Date.now() });
    if (timer.mode === TimerMode.WORK) {
      if (!current) return report('Sélectionnez une tâche avant de commencer !');
      if (current.status === TaskStatus.DONE) return report('Cette tâche est déjà terminée !');
      if (settings.autoPip) void openMini(true);
    }
    unlockAudio();
    dispatch({ type: 'TIMER_START', now: Date.now() });
  };

  /** Contrairement à toggleTimer, ne met jamais en pause et écourte une pause en cours. */
  const startFocus = (report: (message: string) => void = showError) => {
    if (meeting) {
      const activity = meeting.kind === 'messages' ? 'Messagerie' : 'Réunion';
      return report(`${activity} en cours : terminez-la avant de lancer un focus.`);
    }
    if (!current) return report('Sélectionnez une tâche avant de commencer !');
    if (current.status === TaskStatus.DONE) return report('Cette tâche est déjà terminée !');
    if (running && timer.mode === TimerMode.WORK) return;
    if (settings.autoPip) void openMini(true);
    unlockAudio();
    setPrompt(null);
    dispatch({ type: 'FOCUS_START', now: Date.now() });
  };

  /** Termine la tâche en cours et sélectionne la suivante ; un focus en cours continue, sauf s'il touche à sa fin. */
  const finishAndSelectNext = (report: (message: string) => void = showError): string | undefined => {
    const next = nextTask(state, Date.now());
    const finished = current && current.status !== TaskStatus.DONE ? current : undefined;
    if (!next && !finished) return void report('Aucune tâche à faire.');
    const takesBreak = finished && focusNearlyOver(state, Date.now());
    dispatch({ type: 'TASK_NEXT', now: Date.now() });
    if (prompt) {
      // Répond aussi à la question « tâche terminée ? » : la pause démarre.
      setPrompt(null);
      dispatch({ type: 'START_PHASE_NOW', now: Date.now() });
    }
    const message = [
      finished && `« ${taskLabel(finished)} » terminée.`,
      takesBreak && 'Place à la pause.',
      next ? `Tâche suivante : « ${taskLabel(next)} ».` : 'Aucune autre tâche à faire.',
    ]
      .filter(Boolean)
      .join(' ');
    setToast({ id: Date.now(), message });
    return message;
  };

  /** Démarre ou termine l'activité ; si l'autre est en cours, on passe de l'une à l'autre. */
  const toggleActivity = (kind: MeetingState['kind']) => {
    if (meeting?.kind === kind) dispatch({ type: 'MEETING_STOP', now: Date.now() });
    else dispatch({ type: 'MEETING_START', kind, now: Date.now(), label: '' });
  };
  const toggleMeeting = () => toggleActivity('meeting');
  const toggleMessages = () => toggleActivity('messages');
  const continueMessages = () => dispatch({ type: 'MESSAGES_CONTINUE', now: Date.now() });
  const stopMessagesWhenAsked = () => {
    if (meeting?.askedAt) dispatch({ type: 'MEETING_STOP', now: Date.parse(meeting.askedAt) });
  };

  const selectTask = (task: Task) => {
    if (task.status === TaskStatus.DONE) return showError('Tâche terminée : rouvrez-la pour la sélectionner.');
    dispatch({ type: 'TASK_SELECT', id: task.id, now: Date.now() });
  };

  /** Avertissement si lancer une génération sur cette tâche dépasse la limite choisie. */
  const generationWarning = (task: Task): string | undefined => {
    // Une génération en cours ou bloquée compte déjà parmi les générations simultanées.
    const counted = task.generation && task.generation.state !== 'review';
    const open = generations.running + generations.blocked + (counted ? 0 : 1);
    if (settings.maxGenerations === 0 || open <= settings.maxGenerations) return undefined;
    const review = generations.review - (task.generation?.state === 'review' ? 1 : 0);
    const message = `${open} générations simultanées, pour une limite fixée à ${settings.maxGenerations}.`;
    return review > 0 ? `${message} ${review} à relire d'abord.` : message;
  };

  /** Lance une génération IA sur la tâche, ou la marque « à relire » si elle est en cours. */
  const toggleGeneration = (task: Task | undefined) => {
    if (!task || task.status === TaskStatus.DONE) return showError('Sélectionnez une tâche à confier à une IA !');
    const next = nextGenerationState(task);
    dispatch({ type: 'GENERATION_SET', id: task.id, state: next, now: Date.now() });
    const warning = next === 'running' && generationWarning(task);
    if (warning) setToast({ id: Date.now(), message: warning });
  };

  /** Confie la tâche active à l'IA (ou la relance) et démarre le focus sur la suivante. */
  const delegateAndContinue = (report: (message: string) => void = showError): string | undefined => {
    if (!current || current.status === TaskStatus.DONE) return void report('Sélectionnez une tâche à confier à une IA !');
    const next = nextTask(state, Date.now());
    if (next && !meeting && settings.autoPip && !running && timer.mode === TimerMode.WORK) void openMini(true);
    unlockAudio();
    dispatch({ type: 'TASK_DELEGATE', now: Date.now() });
    if (prompt) {
      // La question « tâche terminée ? » a sa réponse : la pause démarre.
      setPrompt(null);
      dispatch({ type: 'START_PHASE_NOW', now: Date.now() });
    }
    const message = [
      `« ${taskLabel(current)} » confiée à l'IA.`,
      next ? `À vous : « ${taskLabel(next)} ».` : 'Aucune autre tâche à faire : elle reste sélectionnée.',
      generationWarning(current),
    ]
      .filter(Boolean)
      .join(' ');
    setToast({ id: Date.now(), message });
    return message;
  };

  const deleteTask = (task: Task) => {
    const index = state.tasks.findIndex((t) => t.id === task.id);
    dispatch({ type: 'TASK_DELETE', id: task.id, now: Date.now() });
    setToast({
      id: Date.now(),
      message: `Tâche « ${task.title} » supprimée.`,
      actionLabel: 'Annuler',
      onAction: () => dispatch({ type: 'TASK_RESTORE', task, index }),
    });
  };

  const answerPrompt = (done: boolean) => {
    if (!prompt) return;
    if (done) dispatch({ type: 'PROMPT_TASK_DONE', taskId: prompt.taskId, now: Date.now() });
    else dispatch({ type: 'START_PHASE_NOW', now: Date.now() });
    setPrompt(null);
  };

  const restoreBackup = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text());
      if (!raw || !Array.isArray(raw.tasks)) throw new Error('format');
      const restored = migrateState(raw);
      const ok = await native.confirm(
        `Restaurer « ${file.name} » ?\n\n${restored.tasks.length} tâche(s) et ${restored.sessions.length} session(s) remplaceront les données actuelles.\nUne copie des données actuelles sera faite dans backups/.`,
        'Restaurer',
      );
      if (!ok) return;
      try {
        await native.backupNow();
      } catch {
        throw new Error('backup');
      }
      dispatch({ type: 'LOAD', state: restored });
      setToast({ id: Date.now(), message: 'Sauvegarde restaurée.' });
    } catch (e) {
      const msg =
        e instanceof Error && e.message === 'backup'
          ? 'Restauration annulée : la copie de sécurité des données actuelles a échoué.'
          : "Ce fichier n'est pas une sauvegarde PomoTasker valide.";
      setToast({ id: Date.now(), message: msg, tone: 'error' });
    }
  };

  // --- Commandes venant de la zone de notification, du raccourci système et de la mini-fenêtre ---
  const remoteToggle = (report?: (message: string) => void) => (prompt ? answerPrompt(false) : toggleTimer(report));
  const commandRef = useRef<(command: string) => void>(() => {});
  commandRef.current = (command) => {
    if (!ready) return;
    if (command === 'toggle-mini') void openMini();
    // La fenêtre est peut-être masquée : les erreurs et confirmations passent par une notification.
    const notify = (message: string) => void native.notify('PomoTasker', message).catch(logError('Notification impossible'));
    const confirm = (message: string) => {
      if (settings.notificationsEnabled && !document.hasFocus()) notify(message);
    };
    if (command === 'toggle-timer') remoteToggle(notify);
    if (command === 'start-focus') startFocus(notify);
    if (command === 'next-task') {
      const message = finishAndSelectNext(notify);
      if (message) confirm(message);
    }
    if (command === 'delegate-task') {
      const message = delegateAndContinue(notify);
      if (message) confirm(message);
    }
    if (command === 'toggle-meeting') {
      toggleMeeting();
      confirm(meeting?.kind === 'meeting' ? 'Réunion terminée.' : 'Réunion démarrée.');
    }
    if (command === 'toggle-messages') {
      toggleMessages();
      confirm(meeting?.kind === 'messages' ? 'Messagerie terminée.' : 'Messagerie démarrée.');
    }
  };
  useEffect(() => subscribe<string>('app:command', (c) => commandRef.current(c)), []);

  const view: TimerView = {
    mode: timer.mode,
    remaining,
    total: phaseSeconds(settings, timer.mode),
    running,
    task: current,
    error,
    meetingElapsed,
    meetingLabel: meeting?.label ?? '',
    meetingKind: meeting?.kind ?? 'meeting',
    messagesAskedAt: meeting?.askedAt ?? null,
    workDuration: settings.workDuration,
    cyclesSinceLongBreak: timer.cyclesSinceLongBreak,
    longBreakInterval: settings.longBreakInterval,
    longBreakEnabled: settings.longBreakEnabled,
    goal: { done: todayStats(state, now).pomodoros, target: settings.dailyGoal },
    generations,
    shortcuts: settings.shortcuts,
  };
  // Comparaison en JSON : un seul envoi par changement visible, et non quatre par seconde.
  const snapshotJson = JSON.stringify({ view, theme } satisfies MiniSnapshot);
  const pushSnapshot = () => void sendToMini(JSON.parse(snapshotJson)).catch(logError('Mini-fenêtre non mise à jour'));
  useEffect(() => {
    if (ready) pushSnapshot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, snapshotJson]);

  const miniRef = useRef<(a: MiniAction) => void>(() => {});
  miniRef.current = (a) => {
    if (!ready) return;
    if (a.type === 'ready') pushSnapshot();
    if (a.type === 'toggle') remoteToggle();
    if (a.type === 'next') finishAndSelectNext();
    if (a.type === 'skip' && !meeting) dispatch({ type: 'TIMER_SKIP', now: Date.now() });
    if (a.type === 'meeting') toggleMeeting();
    if (a.type === 'messages') toggleMessages();
    if (a.type === 'messages-continue') continueMessages();
    if (a.type === 'messages-stop-asked') stopMessagesWhenAsked();
    if (a.type === 'label') dispatch({ type: 'MEETING_LABEL', label: a.label });
  };
  useEffect(() => subscribe<MiniAction>('mini:action', (a) => miniRef.current(a)), []);

  // --- Fermeture : enregistrer avant de quitter ---
  const quitRef = useRef<() => Promise<void>>(async () => {});
  quitRef.current = async () => {
    try {
      await flush();
    } catch {
      await native.cancelQuit();
      if (!(await native.confirm("Vos dernières modifications n'ont pas pu être enregistrées. Quitter quand même ?", 'Quitter'))) return;
    }
    await native.finishQuit();
  };
  useEffect(() => subscribe('app:flush', () => void quitRef.current().catch(logError('Fermeture impossible'))), []);

  // Raccourcis clavier (désactivés pendant la saisie et quand une fenêtre de dialogue est ouverte).
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutRef.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
    if (prompt || planning || !ready) return;
    const combo = comboFromEvent(e);
    const action = combo && SHORTCUT_ACTIONS.find(({ id }) => settings.shortcuts[id].local === combo);
    if (!action) return;
    e.preventDefault(); // évite aussi d'activer le bouton qui a le focus
    if (e.repeat) return; // touche maintenue : ne pas terminer toute la liste
    switch (action.id) {
      case 'toggle-timer':
        return toggleTimer();
      case 'start-focus':
        return startFocus();
      case 'next-task':
        return void finishAndSelectNext();
      case 'delegate-task':
        return void delegateAndContinue();
      case 'toggle-generation':
        return toggleGeneration(current);
      case 'toggle-meeting':
        return toggleMeeting();
      case 'toggle-messages':
        return toggleMessages();
      case 'skip-phase':
        if (!meeting) dispatch({ type: 'TIMER_SKIP', now: Date.now() });
        return;
      case 'new-task':
        if (state.ui.isCompact) return;
        setTab('tasks');
        taskInputRef.current?.focus();
        return;
      case 'toggle-compact':
        return dispatch({ type: 'UI_UPDATE', patch: { isCompact: !state.ui.isCompact } });
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // --- Rendu ---

  const timerCard = (compact: boolean) => (
    <TimerCard
      {...view}
      compact={compact}
      onToggle={() => toggleTimer()}
      onReset={() => dispatch({ type: 'TIMER_RESET', now: Date.now() })}
      onSkip={() => dispatch({ type: 'TIMER_SKIP', now: Date.now() })}
      onNext={() => finishAndSelectNext()}
      onMeeting={toggleMeeting}
      onMessages={toggleMessages}
      onMessagesContinue={continueMessages}
      onMessagesStopAsked={stopMessagesWhenAsked}
      onMeetingLabel={(label) => dispatch({ type: 'MEETING_LABEL', label })}
    />
  );

  if (!ready) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
        {status === 'loading' ? (
          <p className="text-zinc-500 text-sm">Chargement…</p>
        ) : (
          <div className="max-w-sm text-center space-y-4">
            <AlertTriangle className="w-8 h-8 text-red-400 mx-auto" />
            <p className="text-sm text-zinc-300">
              Impossible de charger vos données. Rien ne sera enregistré tant que le chargement n'a pas réussi (protection contre
              l'écrasement de data.json). Des copies quotidiennes se trouvent dans le dossier <code>backups/</code>.
            </p>
            <div className="flex flex-col gap-2 items-center">
              <button onClick={() => void retryLoad()} className="px-4 py-2 rounded-xl bg-emerald-500 text-black font-bold text-sm">
                Réessayer
              </button>
              <button
                onClick={() => void native.openDataDir().catch(logError('Ouverture du dossier impossible'))}
                className="text-xs text-zinc-400 hover:text-zinc-200 underline"
              >
                Ouvrir le dossier des données
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const compact = state.ui.isCompact;
  const breakLabel = timer.mode === TimerMode.LONG_BREAK ? 'pause longue' : 'pause';
  const promptTask = prompt ? state.tasks.find((t) => t.id === prompt.taskId) : undefined;
  const headerBtn =
    'flex items-center gap-2 text-xs font-medium text-zinc-400 hover:text-zinc-50 transition-colors px-3 py-1.5 rounded-full border border-zinc-800 hover:border-zinc-700';
  const iconBtn = 'p-2 rounded-full border transition-colors text-zinc-400 border-zinc-800 hover:border-zinc-700';

  return (
    <div className={`min-h-screen bg-zinc-950 text-zinc-100 font-sans selection:bg-emerald-500/30 ${compact ? 'flex items-center justify-center p-4' : ''}`}>
      <AnimatePresence>
        {prompt && promptTask && (
          <CompletionPrompt
            taskTitle={taskLabel(promptTask)}
            secondsLeft={promptSecondsLeft}
            breakLabel={breakLabel}
            generations={generationsText}
            onDone={() => answerPrompt(true)}
            onNotYet={() => answerPrompt(false)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {planning && (
          <DayPlanner
            state={state}
            today={localDateKey(now)}
            onClose={closePlanner}
            onConfirm={(taskIds) => {
              dispatch({ type: 'DAY_PLAN', day: localDateKey(Date.now()), taskIds });
              setPlanning(false);
              setTab('tasks');
            }}
          />
        )}
      </AnimatePresence>

      <Toast toast={toast} onClose={closeToast} />
      {saveError && (
        <div
          className="sticky top-0 z-30 border-b text-xs px-4 py-2 flex items-center justify-center gap-2 bg-red-950 border-red-800 text-red-200"
          role="alert"
        >
          <AlertTriangle className="w-4 h-4" /> {saveError}
        </div>
      )}

      <input
        ref={restoreInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void restoreBackup(file);
        }}
      />

      <div className={compact ? 'w-full max-w-[340px]' : 'max-w-2xl mx-auto px-6 py-12'}>
        {compact ? (
          <div className="flex justify-between items-center mb-4">
            <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">PomoTasker</span>
            <div className="flex gap-2">
              <button
                onClick={() => void openMini()}
                className="p-1.5 rounded-lg transition-colors bg-zinc-800 text-zinc-400 hover:text-zinc-50"
                title="Mini-fenêtre (toujours visible)"
                aria-label="Mini-fenêtre"
              >
                <PictureInPicture2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => dispatch({ type: 'UI_UPDATE', patch: { isCompact: false } })}
                className="p-1.5 rounded-lg bg-zinc-800 text-zinc-400 hover:text-zinc-50 transition-colors"
                title={withShortcut('Mode normal', settings.shortcuts, 'toggle-compact')}
                aria-label="Mode normal"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <header className="flex justify-between items-center mb-12 gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center">
                <Clock className="w-5 h-5 text-black" />
              </div>
              <h1 className="text-xl font-bold tracking-tight">PomoTasker</h1>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => void openMini()} className={iconBtn} title="Mini-fenêtre (toujours visible)" aria-label="Mini-fenêtre">
                <PictureInPicture2 className="w-4 h-4" />
              </button>
              <button
                onClick={() => dispatch({ type: 'UI_UPDATE', patch: { isCompact: true } })}
                className={iconBtn}
                title={withShortcut('Mode compact', settings.shortcuts, 'toggle-compact')}
                aria-label="Mode compact"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
              <button
                onClick={() => setShowSettings((v) => !v)}
                className={`p-2 rounded-full border transition-colors ${showSettings ? 'bg-zinc-800 border-zinc-700 text-zinc-50' : 'text-zinc-400 border-zinc-800 hover:border-zinc-700'}`}
                title="Réglages"
                aria-label="Réglages"
                aria-expanded={showSettings}
              >
                <SettingsIcon className="w-4 h-4" />
              </button>
              <button onClick={() => void runExport(exportJSON(state))} className={headerBtn} title="Télécharger une sauvegarde complète">
                <Download className="w-3.5 h-3.5" /> JSON
              </button>
              <button onClick={() => restoreInputRef.current?.click()} className={iconBtn} title="Restaurer une sauvegarde JSON" aria-label="Restaurer une sauvegarde">
                <Upload className="w-4 h-4" />
              </button>
              <button onClick={() => void runExport(exportCSV(state))} className={headerBtn} title="Sessions et tâches (Excel)">
                <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
              </button>
            </div>
          </header>
        )}

        <AnimatePresence>
          {showSettings && !compact && (
            <SettingsPanel
              settings={settings}
              templates={state.templates}
              projects={state.projects}
              dispatch={dispatch}
              onCaptureShortcut={setCapturingShortcut}
            />
          )}
        </AnimatePresence>

        {timerCard(compact)}
        {!compact && <Generations tasks={state.tasks} aiLinks={state.aiLinks} now={now} dispatch={dispatch} />}

        {!compact && (
          <>
            <TaskForm
              templates={state.templates}
              projects={state.projects}
              defaultProjectId={state.ui.projectFilter}
              selectedTemplateId={state.selectedTemplateId}
              dispatch={dispatch}
              inputRef={taskInputRef}
              placeholder={withShortcut('Sur quoi travaillez-vous ?', settings.shortcuts, 'new-task')}
            />

            <section>
              <div className="flex items-center gap-6 mb-8 border-b border-zinc-900 pb-4 overflow-x-auto" role="tablist">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    role="tab"
                    aria-selected={tab === t.id}
                    onClick={() => setTab(t.id)}
                    className={`text-sm font-bold uppercase tracking-widest transition-colors relative py-2 whitespace-nowrap ${
                      tab === t.id ? 'text-zinc-50' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {t.label}
                    {tab === t.id && <motion.div layoutId="tab-underline" className="absolute bottom-0 left-0 w-full h-0.5 bg-emerald-500" />}
                  </button>
                ))}
              </div>

              {tab === 'tasks' && (
                <TaskList
                  tasks={state.tasks}
                  projects={state.projects}
                  activeTaskId={timer.activeTaskId}
                  waitingIds={waitingTasks(state).map((t) => t.id)}
                  hideCompleted={state.ui.hideCompleted}
                  collapsedGroups={state.ui.collapsedGroups}
                  projectFilter={state.ui.projectFilter}
                  dayPlanned={state.ui.dayPlannedOn === localDateKey(now)}
                  dayOnly={dayInView(state, now) !== undefined}
                  onPlanDay={() => setPlanning(true)}
                  settings={settings}
                  dispatch={dispatch}
                  onSelect={selectTask}
                  onDelete={deleteTask}
                  onGeneration={toggleGeneration}
                />
              )}
              {tab === 'timeline' && (
                <Suspense fallback={<p className="text-sm text-zinc-600">Chargement…</p>}>
                  <Timeline state={state} now={now} dispatch={dispatch} isLight={theme === 'light'} />
                </Suspense>
              )}
              {tab === 'timesheet' && <Timesheet sessions={state.sessions} projects={state.projects} now={now} onExport={(p) => void runExport(p)} />}
            </section>

            <footer className="mt-24 pt-8 border-t border-zinc-900 text-center space-y-2">
              <p className="text-[10px] text-zinc-600">
                Raccourcis :{' '}
                {SHORTCUT_ACTIONS.filter(({ id }) => settings.shortcuts[id].local).map(({ id, short }, i) => (
                  <Fragment key={id}>
                    {i > 0 && ' · '}
                    <kbd>{formatCombo(settings.shortcuts[id].local!)}</kbd> {short}
                  </Fragment>
                ))}
              </p>
              <p className="text-xs text-zinc-600">Restez concentré. Un Pomodoro à la fois.</p>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
