import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AiReport, AppState, TaskStatus, TimerMode } from '../src/types.ts';
import { dayInView, generationCounts, generationSummary, messagesCheckDue, migrateState, nextGenerationState, nextTask, planReminderDue, reducer, remainingSeconds, splitByDay, suggestedForDay, todayStats, waitingTasks } from '../src/state.ts';
import { localDateKey } from '../src/utils/time.ts';

// Données fictives au format v1 (ancienne version de l'application).
const V1 = {
  tasks: [
    { id: 't1', title: '[User Story-1001] Analyse', status: 'TODO', estimated: 1, completed_cycles: 0, created_at: '2026-11-01T08:00:00.000Z' },
    { id: 't2', title: '[User Story-1001] Dev', status: 'TODO', estimated: 2, completed_cycles: 0, created_at: '2026-11-01T08:00:00.000Z' },
    { id: 't3', title: 'Revue de code', status: 'IN_PROGRESS', estimated: 1, completed_cycles: 0, created_at: '2026-11-01T08:00:00.000Z' },
  ],
  workDuration: 25,
  breakDuration: 5,
  activeTaskId: 'inexistant',
  timeLeft: 29,
  mode: 'WORK',
  isActive: true,
  meetingStats: { '2026-11-20': 1800 },
};

const T0 = new Date('2026-11-21T09:00:00').getTime();
const MIN = 60_000;
const fresh = () => migrateState(structuredClone(V1));
const run = (s: AppState, ...actions: Parameters<typeof reducer>[1][]) => actions.reduce(reducer, s);

test('migration v1 : groupes US, id orphelin, timer non relancé, réunions', () => {
  const s = fresh();
  assert.equal(s.version, 2);
  assert.deepEqual([s.tasks[0].usId, s.tasks[0].templateName, s.tasks[0].title], ['1001', 'User Story', 'Analyse']);
  assert.equal(s.timer.activeTaskId, null);
  assert.equal(s.timer.endAt, null);
  assert.equal(s.timer.timeLeft, 25 * 60, 'ancien temps restant ignoré');
  assert.equal(s.tasks[2].status, TaskStatus.TODO, 'une seule tâche en cours : la tâche active');
  assert.equal(s.sessions.length, 1);
  assert.equal(s.sessions[0].kind, 'meeting');
  assert.equal(s.sessions[0].duration, 1800);
  assert.equal(s.settings.calendar.autoMeeting, true);
  assert.deepEqual(s.projects, []);
});

test('migration : la sortie est stable (re-migrer ne change rien)', () => {
  // Comparaison au format JSON (celui de data.json) : les clés « undefined » n'y existent pas.
  const json = (x: unknown) => JSON.parse(JSON.stringify(x));
  const once = json(fresh());
  assert.deepEqual(json(migrateState(once)), once);
});

test('Pomodoro complet puis « terminé » : un seul cycle compté, pause lancée', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  assert.equal(remainingSeconds(s, T0 + MIN), 24 * 60);
  const end = s.timer.endAt!;
  s = reducer(s, { type: 'TIMER_COMPLETE', now: end + 500 });
  const focus = s.sessions.find((x) => x.kind === 'focus')!;
  assert.equal(focus.duration, 1500);
  assert.equal(focus.completedPomodoro, true);
  assert.equal(focus.endTime, new Date(end).toISOString(), 'fin = heure prévue, pas heure de traitement');
  assert.equal(s.timer.mode, TimerMode.BREAK);
  s = reducer(s, { type: 'PROMPT_TASK_DONE', taskId: 't1', now: end + 2000 });
  const t1 = s.tasks.find((t) => t.id === 't1')!;
  assert.equal(t1.completed_cycles, 1);
  assert.equal(t1.status, TaskStatus.DONE);
  assert.notEqual(s.timer.endAt, null);
});

test('les pauses sont enregistrées comme sessions', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't2', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = run(s, { type: 'TIMER_COMPLETE', now: s.timer.endAt! }, { type: 'START_PHASE_NOW', now: s.timer.endAt! + 1000 });
  s = reducer(s, { type: 'TIMER_COMPLETE', now: s.timer.endAt! });
  const brk = s.sessions.find((x) => x.kind === 'break')!;
  assert.equal(brk.duration, 5 * 60);
  assert.equal(s.timer.mode, TimerMode.WORK);
  assert.notEqual(s.timer.endAt, null, 'focus relancé automatiquement (tâche active non terminée)');
});

test('réunion pendant un focus : session partielle conservée, démarrage bloqué pendant la réunion', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't2', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'MEETING_START', now: T0 + 10 * MIN, label: 'Daily' });
  assert.equal(s.sessions[0].duration, 600);
  assert.equal(s.timer.timeLeft, 15 * 60);
  assert.equal(reducer(s, { type: 'TIMER_START', now: T0 + 11 * MIN }).timer.endAt, null);
  s = reducer(s, { type: 'MEETING_STOP', now: T0 + 25 * MIN });
  assert.deepEqual([s.sessions[0].kind, s.sessions[0].duration, s.sessions[0].taskTitle], ['meeting', 900, 'Daily']);
});

test('réunion de l’agenda : arrêt anticipé mémorisé, annulation sans session', () => {
  let s = reducer(fresh(), { type: 'MEETING_START', now: T0, label: 'Comité', eventId: 'evt1', endAt: new Date(T0 + 60 * MIN).toISOString() });
  assert.equal(s.meeting?.eventId, 'evt1');
  const stopped = reducer(s, { type: 'MEETING_STOP', now: T0 + 20 * MIN, dismiss: true });
  assert.equal(stopped.sessions[0].calendarEventId, 'evt1');
  assert.deepEqual(stopped.dismissedEventIds, ['evt1']);
  const cancelled = reducer(s, { type: 'MEETING_CANCEL', dismiss: true });
  assert.equal(cancelled.meeting, null);
  assert.equal(cancelled.sessions.length, s.sessions.length);
  assert.deepEqual(cancelled.dismissedEventIds, ['evt1']);
});

test('changement de tâche et skip enregistrent la session de chaque tâche', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'TASK_SELECT', id: 't2', now: T0 + 5 * MIN });
  assert.deepEqual([s.sessions[0].taskId, s.sessions[0].duration], ['t1', 300]);
  s = reducer(s, { type: 'TIMER_SKIP', now: T0 + 8 * MIN });
  assert.deepEqual([s.sessions[0].taskId, s.sessions[0].duration], ['t2', 180]);
  assert.equal(s.timer.mode, TimerMode.BREAK);
});

test('une tâche terminée ou archivée ne peut pas être sélectionnée', () => {
  let s = reducer(fresh(), { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 });
  assert.equal(reducer(s, { type: 'TASK_SELECT', id: 't1', now: T0 }).timer.activeTaskId, null);
  s = reducer(s, { type: 'TASKS_ARCHIVE_DONE', beforeDay: '2099-01-01' });
  assert.equal(s.tasks.find((t) => t.id === 't1')!.archived, true);
  s = reducer(s, { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 });
  assert.equal(s.tasks.find((t) => t.id === 't1')!.archived, undefined, 'rouvrir désarchive');
});

test('archivage : seules les tâches terminées avant le jour donné', () => {
  let s = run(fresh(), { type: 'TASK_TOGGLE_DONE', id: 't1', now: new Date('2026-11-20T10:00:00').getTime() }, { type: 'TASK_TOGGLE_DONE', id: 't2', now: T0 });
  s = reducer(s, { type: 'TASKS_ARCHIVE_DONE', beforeDay: '2026-11-21' });
  assert.equal(s.tasks.find((t) => t.id === 't1')!.archived, true);
  assert.equal(s.tasks.find((t) => t.id === 't2')!.archived, undefined);
});

test('pause longue après 4 Pomodoros', () => {
  let s = reducer(fresh(), { type: 'TASK_SELECT', id: 't2', now: T0 });
  let clock = T0;
  for (let i = 1; i <= 4; i++) {
    s = reducer(s, { type: 'TIMER_START', now: clock });
    clock = s.timer.endAt!;
    s = reducer(s, { type: 'TIMER_COMPLETE', now: clock });
    if (i < 4) {
      assert.equal(s.timer.mode, TimerMode.BREAK);
      s = reducer(s, { type: 'START_PHASE_NOW', now: clock });
      clock = s.timer.endAt!;
      s = reducer(s, { type: 'TIMER_COMPLETE', now: clock });
      s = reducer(s, { type: 'TIMER_PAUSE', now: clock });
    }
  }
  assert.equal(s.timer.mode, TimerMode.LONG_BREAK);
  assert.equal(s.timer.timeLeft, 15 * 60);
});

test('rechargement tardif : session limitée à la durée prévue, pas d’enchaînement', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'TIMER_COMPLETE', now: T0 + 3 * 3600_000 });
  assert.equal(s.sessions[0].duration, 1500);
  assert.equal(s.timer.endAt, null);
});

test('absence retirée : focus en cours coupé au début de l’absence et mis en pause', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't2', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'IDLE_DISCARD', idleStart: T0 + 10 * MIN, now: T0 + 20 * MIN });
  assert.equal(s.sessions[0].duration, 600);
  assert.equal(s.timer.endAt, null);
  assert.equal(s.timer.timeLeft, 15 * 60, 'le temps d’absence est rendu au minuteur');
});

test('absence retirée : une session déjà close est tronquée', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't2', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'TIMER_COMPLETE', now: s.timer.endAt! });
  s = reducer(s, { type: 'IDLE_DISCARD', idleStart: T0 + 15 * MIN, now: T0 + 40 * MIN });
  const focus = s.sessions.find((x) => x.kind === 'focus')!;
  assert.equal(focus.duration, 900);
  assert.equal(focus.completedPomodoro, undefined);
});

test('projets : ajout, rattachement, suppression sans perte de tâche', () => {
  let s = reducer(fresh(), { type: 'PROJECT_ADD', name: 'Client A' });
  const pid = s.projects[0].id;
  s = run(s, { type: 'TASK_UPDATE', id: 't3', patch: { projectId: pid, dueDate: '2026-11-25' } }, { type: 'UI_UPDATE', patch: { projectFilter: pid } });
  assert.equal(s.tasks[2].projectId, pid);
  assert.equal(s.tasks[2].dueDate, '2026-11-25');
  s = run(s, { type: 'TASK_SELECT', id: 't3', now: T0 }, { type: 'TIMER_START', now: T0 }, { type: 'TIMER_PAUSE', now: T0 + 5 * MIN });
  assert.equal(s.sessions[0].projectId, pid, 'la session garde le projet');
  s = reducer(s, { type: 'PROJECT_DELETE', id: pid });
  assert.equal(s.tasks.length, 3);
  assert.equal(s.tasks[2].projectId, undefined);
  assert.equal(s.ui.projectFilter, null);
  assert.equal(reducer(s, { type: 'TASK_UPDATE', id: 't3', patch: { dueDate: 'n’importe quoi' } }).tasks[2].dueDate, undefined);
});

test('splitByDay : une session à cheval sur minuit est répartie', () => {
  const start = new Date('2026-11-20T23:30:00');
  const parts = splitByDay({ startTime: start.toISOString(), endTime: new Date(start.getTime() + 60 * MIN).toISOString() });
  assert.deepEqual(parts, [
    ['2026-11-20', 1800],
    ['2026-11-21', 1800],
  ]);
});

test('statistiques du jour et objectif', () => {
  let s = run(fresh(), { type: 'SETTINGS_UPDATE', patch: { dailyGoal: 6 } }, { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = reducer(s, { type: 'TIMER_COMPLETE', now: s.timer.endAt! });
  const st = todayStats(s, T0 + 30 * MIN);
  assert.equal(st.pomodoros, 1);
  assert.equal(st.goal, 6);
  assert.equal(st.focus, 1500);
});

test('dates locales (pas d’UTC)', () => {
  assert.equal(localDateKey(new Date('2026-11-21T00:30:00')), '2026-11-21');
});

test('réglages de bureau : valeurs par défaut pour des données issues de la version web', () => {
  const s = fresh();
  assert.equal(s.settings.closeToTray, true);
  assert.equal(s.settings.globalShortcut, false);
  assert.equal(migrateState({ ...s, settings: { ...s.settings, closeToTray: false } }).settings.closeToTray, false);
});

test('tâche suivante : ordre affiché, retour au début, tâches terminées et autres projets ignorés', () => {
  const s = fresh();
  // Ordre brut t1, t3, t2 ; affiché t1, t2 (même US) puis t3.
  const at = (activeTaskId: string | null, base = s): AppState => ({
    ...base,
    tasks: [base.tasks[0], base.tasks[2], base.tasks[1]],
    timer: { ...base.timer, activeTaskId },
  });
  assert.equal(nextTask(at(null), T0)?.id, 't1');
  assert.equal(nextTask(at('t1'), T0)?.id, 't2');
  assert.equal(nextTask(at('t2'), T0)?.id, 't3');
  assert.equal(nextTask(at('t3'), T0)?.id, 't1');
  assert.equal(nextTask(at('t1', reducer(s, { type: 'TASK_TOGGLE_DONE', id: 't2', now: T0 })), T0)?.id, 't3');
  const filtered = at('t1');
  filtered.ui = { ...filtered.ui, projectFilter: 'p1' };
  assert.equal(nextTask(filtered, T0), undefined);
  filtered.tasks = filtered.tasks.map((t) => (t.id === 't3' ? { ...t, projectId: 'p1' } : t));
  assert.equal(nextTask(filtered, T0)?.id, 't3');
  assert.equal(nextTask({ ...s, tasks: [s.tasks[0]], timer: { ...s.timer, activeTaskId: 't1' } }, T0), undefined);
});

test('mise en focus : écourte la pause, sans effet en réunion, en focus ou sans tâche', () => {
  assert.equal(reducer(fresh(), { type: 'FOCUS_START', now: T0 }).timer.endAt, null);
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_SKIP', now: T0 }, { type: 'TIMER_START', now: T0 });
  assert.equal(s.timer.mode, TimerMode.BREAK);
  s = reducer(s, { type: 'FOCUS_START', now: T0 + 2 * MIN });
  assert.equal(s.timer.mode, TimerMode.WORK);
  assert.equal(s.timer.endAt, T0 + 27 * MIN);
  assert.equal(s.sessions[0].kind, 'break');
  assert.equal(s.sessions[0].duration, 120);
  assert.equal(reducer(s, { type: 'FOCUS_START', now: T0 + 3 * MIN }), s);
  const inMeeting = reducer(s, { type: 'MEETING_START', now: T0 + 4 * MIN, label: '' });
  assert.equal(reducer(inMeeting, { type: 'FOCUS_START', now: T0 + 5 * MIN }), inMeeting);
});

test('terminer et passer à la suivante : le focus continue, chaque tâche a sa session', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  const { endAt } = s.timer;
  s = reducer(s, { type: 'TASK_NEXT', now: T0 + 10 * MIN + 300 });
  assert.equal(s.tasks.find((t) => t.id === 't1')!.status, TaskStatus.DONE);
  assert.equal(s.tasks.find((t) => t.id === 't1')!.completed_cycles, 1);
  assert.equal(s.sessions[0].taskId, 't1');
  assert.equal(s.sessions[0].duration, 600);
  assert.deepEqual([s.timer.activeTaskId, s.timer.sessionTaskId, s.timer.endAt], ['t2', 't2', endAt]);
});

test('terminer et passer à la suivante : minuteur arrêté, pause et dernière tâche', () => {
  let s = run(fresh(), { type: 'TASK_NEXT', now: T0 });
  assert.equal(s.timer.activeTaskId, 't1', 'sans tâche active : sélectionne la première');
  assert.ok(s.tasks.every((t) => t.status !== TaskStatus.DONE));
  s = reducer(s, { type: 'TASK_NEXT', now: T0 });
  assert.deepEqual([s.timer.activeTaskId, s.timer.endAt], ['t2', null]);
  s = run(s, { type: 'TIMER_SKIP', now: T0 }, { type: 'TIMER_START', now: T0 });
  const { endAt } = s.timer;
  s = reducer(s, { type: 'TASK_NEXT', now: T0 + MIN });
  assert.deepEqual([s.timer.activeTaskId, s.timer.mode, s.timer.endAt], ['t3', TimerMode.BREAK, endAt]);
  s = run(s, { type: 'FOCUS_START', now: T0 + 2 * MIN }, { type: 'TASK_NEXT', now: T0 + 3 * MIN });
  assert.deepEqual([s.timer.activeTaskId, s.timer.endAt], [null, null], 'plus rien à faire : le focus s’arrête');
  assert.ok(s.tasks.every((t) => t.status === TaskStatus.DONE));
});

test('planifier la journée : vue du jour, tâche suivante et ajout limités aux tâches choisies', () => {
  const today = localDateKey(T0);
  let s = run(fresh(), { type: 'DAY_PLAN', day: today, taskIds: ['t1', 't3'] });
  assert.equal(dayInView(s, T0), today);
  assert.equal(dayInView(s, T0 + 24 * 60 * MIN), undefined, 'le lendemain, tout est de nouveau affiché');
  s = run(s, { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TASK_NEXT', now: T0 });
  assert.equal(s.timer.activeTaskId, 't3', 't2 n’est pas prévue');
  s = reducer(s, { type: 'TASK_ADD', title: 'Imprévu', estimated: 1, now: T0 });
  assert.equal(s.tasks[0].plannedFor, today);
  // Replanifier sans t3 : la tâche terminée reste dans la journée.
  s = reducer(s, { type: 'DAY_PLAN', day: today, taskIds: ['t2'] });
  assert.deepEqual(s.tasks.filter((t) => t.plannedFor === today).map((t) => t.id), ['t1', 't2']);
  s = reducer(s, { type: 'UI_UPDATE', patch: { todayOnly: false } });
  assert.equal(reducer(s, { type: 'TASK_ADD', title: 'Plus tard', estimated: 1, now: T0 }).tasks[0].plannedFor, undefined);
  const reloaded = migrateState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(reloaded.ui, s.ui);
  assert.equal(reloaded.tasks.find((t) => t.id === 't2')!.plannedFor, today);
});

test('suggestions du jour : reports et échéances, puis uniquement le choix déjà fait', () => {
  let s = run(
    fresh(),
    { type: 'DAY_PLAN', day: '2026-11-20', taskIds: ['t1'] },
    { type: 'TASK_UPDATE', id: 't2', patch: { dueDate: '2026-11-21' } },
    { type: 'TASK_UPDATE', id: 't3', patch: { dueDate: '2026-11-22' } },
  );
  assert.deepEqual(suggestedForDay(s, '2026-11-21'), ['t1', 't2']);
  s = reducer(s, { type: 'DAY_PLAN', day: '2026-11-21', taskIds: ['t3'] });
  assert.deepEqual(suggestedForDay(s, '2026-11-21'), ['t3']);
});

test('rappel de planification : à partir de l’heure réglée, une fois par jour, si rien n’est planifié', () => {
  const today = localDateKey(T0); // T0 = 9 h
  const s = fresh();
  assert.equal(s.settings.planReminderTime, '09:00');
  assert.equal(planReminderDue(s, T0 - MIN), false);
  assert.equal(planReminderDue(s, T0), true);
  assert.equal(planReminderDue(s, T0 + 5 * 60 * MIN), true, 'application ouverte plus tard');
  assert.equal(planReminderDue(reducer(s, { type: 'DAY_PLAN', day: today, taskIds: ['t1'] }), T0), false);
  const reminded = reducer(s, { type: 'UI_UPDATE', patch: { planRemindedOn: today } });
  assert.equal(planReminderDue(reminded, T0 + MIN), false);
  assert.equal(planReminderDue(reminded, T0 + 24 * 60 * MIN), true);
  assert.equal(planReminderDue({ ...s, tasks: [] }, T0), false);
  assert.equal(planReminderDue(reducer(s, { type: 'PLAN_REMINDER_SET', enabled: false, now: T0 - MIN }), T0), false);
});

test('rappel de planification : changement d’heure', () => {
  const reminded = reducer(fresh(), { type: 'UI_UPDATE', patch: { planRemindedOn: localDateKey(T0) } });
  const later = reducer(reminded, { type: 'PLAN_REMINDER_SET', time: '09:30', now: T0 });
  assert.equal(planReminderDue(later, T0 + 29 * MIN), false);
  assert.equal(planReminderDue(later, T0 + 30 * MIN), true, 'une heure à venir relance le rappel du jour');
  const earlier = reducer(fresh(), { type: 'PLAN_REMINDER_SET', time: '08:00', now: T0 });
  assert.equal(planReminderDue(earlier, T0 + MIN), false, 'heure déjà passée : à partir de demain');
  assert.equal(planReminderDue(earlier, T0 + 23 * 60 * MIN), true);
  assert.equal(migrateState(JSON.parse(JSON.stringify(earlier))).settings.planReminderTime, '08:00');
  assert.equal(migrateState({ ...fresh(), settings: { planReminderTime: '25:99' } }).settings.planReminderTime, '09:00');
});

test('générations IA : suivies en parallèle, sans toucher au minuteur ni à la tâche active', () => {
  const before = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  const s = run(
    before,
    { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 },
    { type: 'GENERATION_SET', id: 't3', state: 'running', now: T0 },
    { type: 'GENERATION_SET', id: 't3', state: 'review', now: T0 + MIN },
  );
  assert.deepEqual(s.timer, before.timer);
  assert.deepEqual(s.sessions.filter((x) => x.kind !== 'ai'), before.sessions, 'temps de travail inchangé');
  assert.deepEqual(generationCounts(s.tasks), { running: 1, blocked: 0, review: 1 });
  assert.equal(generationSummary(generationCounts(s.tasks)), '1 à relire · 1 en cours');
  assert.deepEqual(migrateState(JSON.parse(JSON.stringify(s))).tasks[2].generation, s.tasks[2].generation, 'conservées au rechargement');
});

test('générations IA : débloquée, elle continue ; relancée après relecture, elle repart de zéro', () => {
  const gen = (s: AppState) => s.tasks.find((t) => t.id === 't2')!.generation!;
  let s = run(
    fresh(),
    { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 },
    { type: 'GENERATION_SET', id: 't2', state: 'blocked', now: T0 + MIN },
    { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 + 2 * MIN },
  );
  assert.equal(gen(s).startedAt, new Date(T0).toISOString());
  assert.equal(nextGenerationState(s.tasks[1]), 'review');
  s = run(s, { type: 'GENERATION_SET', id: 't2', state: 'review', now: T0 + 3 * MIN }, { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 + 4 * MIN });
  assert.equal(gen(s).startedAt, new Date(T0 + 4 * MIN).toISOString());
});

test('relire une génération en plein focus : le minuteur continue et le temps va à la bonne tâche', () => {
  let s = run(
    fresh(),
    { type: 'TASK_SELECT', id: 't1', now: T0 },
    { type: 'TIMER_START', now: T0 },
    { type: 'GENERATION_SET', id: 't2', state: 'review', now: T0 },
  );
  const { endAt } = s.timer;
  s = reducer(s, { type: 'GENERATION_REVIEW', id: 't2', now: T0 + 10 * MIN });
  assert.equal(s.timer.endAt, endAt);
  assert.equal(s.timer.activeTaskId, 't2');
  assert.equal(s.tasks[1].generation, undefined);
  s = reducer(s, { type: 'TIMER_COMPLETE', now: endAt! });
  const focus = s.sessions.filter((x) => x.kind === 'focus').map((x) => [x.taskId, x.duration]);
  assert.deepEqual(focus, [['t2', 15 * 60], ['t1', 10 * 60]]);
});

test('terminer une tâche arrête le suivi de sa génération', () => {
  const started = reducer(fresh(), { type: 'GENERATION_SET', id: 't1', state: 'running', now: T0 });
  assert.equal(reducer(started, { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 }).tasks[0].generation, undefined);
  const done = reducer(started, { type: 'PROMPT_TASK_DONE', taskId: 't1', now: T0 });
  assert.equal(done.tasks[0].generation, undefined);
  assert.equal(reducer(done, { type: 'GENERATION_SET', id: 't1', state: 'running', now: T0 }).tasks[0].generation, undefined);
  const invalid = { ...V1, tasks: [{ ...V1.tasks[0], generation: { state: 'autre', startedAt: 'x' } }] };
  assert.equal(migrateState(invalid).tasks[0].generation, undefined);
});

test('temps IA : seul le temps de génération compte, à part du focus, et les générations simultanées s’additionnent', () => {
  const s = run(
    fresh(),
    { type: 'GENERATION_SET', id: 't1', state: 'running', now: T0 },
    { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 },
    { type: 'GENERATION_SET', id: 't2', state: 'blocked', now: T0 + 10 * MIN },
    { type: 'GENERATION_SET', id: 't2', state: 'running', now: T0 + 15 * MIN }, // 5 min d'attente non comptées
    { type: 'GENERATION_SET', id: 't2', state: 'review', now: T0 + 20 * MIN },
    { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 + 30 * MIN }, // terminée pendant la génération
    { type: 'GENERATION_REVIEW', id: 't2', now: T0 + 40 * MIN }, // attente de relecture non comptée
  );
  const ai = s.sessions.filter((x) => x.kind === 'ai').map((x) => [x.taskId, x.duration / 60]);
  assert.deepEqual(ai, [['t2', 5], ['t1', 30], ['t2', 10]]);
  const stats = todayStats(s, T0 + 40 * MIN);
  assert.deepEqual([stats.ai, stats.focus], [45 * 60, 0]);
  assert.equal(migrateState(JSON.parse(JSON.stringify(s))).sessions.filter((x) => x.kind === 'ai').length, 3, 'conservé au rechargement');
});

test('temps IA : compté si on répond « terminé » ou si on arrête le suivi, ignoré sous 10 s', () => {
  const started = reducer(fresh(), { type: 'GENERATION_SET', id: 't1', state: 'running', now: T0 });
  const ai = (s: AppState) => s.sessions.filter((x) => x.kind === 'ai').map((x) => x.duration);
  assert.deepEqual(ai(reducer(started, { type: 'PROMPT_TASK_DONE', taskId: 't1', now: T0 + MIN })), [60]);
  assert.deepEqual(ai(reducer(started, { type: 'GENERATION_SET', id: 't1', state: null, now: T0 + MIN })), [60]);
  assert.deepEqual(ai(reducer(started, { type: 'GENERATION_SET', id: 't1', state: null, now: T0 + 5000 })), []);
});

test('tâche IA bloquée : elle devient la prochaine, et terminer la tâche en cours y mène sans arrêter le focus', () => {
  const s = run(
    fresh(),
    { type: 'DAY_PLAN', day: localDateKey(T0), taskIds: ['t1', 't2'] },
    { type: 'TASK_SELECT', id: 't1', now: T0 },
    { type: 'TIMER_START', now: T0 },
    { type: 'GENERATION_SET', id: 't3', state: 'running', now: T0 },
  );
  assert.equal(nextTask(s, T0)?.id, 't2', 'une génération en cours ne demande rien');
  const blocked = reducer(s, { type: 'GENERATION_SET', id: 't3', state: 'blocked', now: T0 + MIN });
  assert.equal(nextTask(blocked, T0 + MIN)?.id, 't3');
  assert.equal(blocked.tasks[2].plannedFor, localDateKey(T0), 'visible dans « Ma journée »');
  for (const action of [{ type: 'TASK_NEXT', now: T0 + 2 * MIN }, { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 + 2 * MIN }] as const) {
    const done = reducer(blocked, action);
    assert.equal(done.tasks[0].status, TaskStatus.DONE);
    assert.deepEqual([done.timer.activeTaskId, done.timer.sessionTaskId, done.timer.endAt], ['t3', 't3', s.timer.endAt]);
  }
  const ended = reducer(blocked, { type: 'TIMER_COMPLETE', now: s.timer.endAt! });
  const answered = reducer(ended, { type: 'PROMPT_TASK_DONE', taskId: 't1', now: s.timer.endAt! + 1000 });
  assert.equal(answered.timer.activeTaskId, 't3');
  assert.equal(answered.timer.mode, TimerMode.BREAK, 'la pause est respectée');
});

test('tâches en attente : bloquées avant celles à relire, la plus ancienne d’abord', () => {
  const s = run(
    fresh(),
    { type: 'GENERATION_SET', id: 't1', state: 'review', now: T0 },
    { type: 'GENERATION_SET', id: 't2', state: 'blocked', now: T0 + 2 * MIN },
    { type: 'GENERATION_SET', id: 't3', state: 'blocked', now: T0 + MIN },
  );
  assert.deepEqual(waitingTasks(s).map((t) => t.id), ['t3', 't2', 't1']);
});

test('confier à l’IA : la tâche repart en génération et le focus passe à la suivante', () => {
  let s = run(
    fresh(),
    { type: 'GENERATION_SET', id: 't1', state: 'blocked', now: T0 },
    { type: 'TASK_SELECT', id: 't1', now: T0 },
    { type: 'TASK_DELEGATE', now: T0 + MIN },
  );
  assert.equal(s.tasks[0].generation?.state, 'running');
  assert.equal(s.timer.activeTaskId, 't2');
  assert.equal(s.timer.sessionTaskId, 't2', 'focus démarré');
  const { endAt } = s.timer;
  s = reducer(s, { type: 'TASK_DELEGATE', now: T0 + 5 * MIN });
  assert.deepEqual([s.timer.activeTaskId, s.timer.endAt], ['t3', endAt], 'un focus en cours continue');
  const last = reducer(s, { type: 'TASK_DELEGATE', now: T0 + 6 * MIN });
  assert.equal(last.timer.activeTaskId, 't3', 'rien d’autre à faire : la tâche reste active');
  assert.equal(generationCounts(last.tasks).running, 3);
});

// --- Sessions Claude Code ---

const report = (id: string, state: AiReport['state'], at: number, promptAt = at): AiReport => ({ id, state, at, promptAt, folder: 'demo' });
const sync = (now: number, ...reports: AiReport[]) => ({ type: 'AI_SYNC', reports, now }) as const;
const gens = (s: AppState) => s.tasks.map((t) => t.generation?.state);
const linkOf = (s: AppState, id: string) => s.aiLinks.find((l) => l.id === id);
/** Session s1 sur t1, puis s2 sur t2. */
const twoSessions = () =>
  run(
    fresh(),
    { type: 'TASK_SELECT', id: 't1', now: T0 },
    sync(T0, report('s1', 'running', T0)),
    { type: 'TASK_SELECT', id: 't2', now: T0 + MIN },
    sync(T0 + MIN, report('s1', 'running', T0), report('s2', 'running', T0 + MIN)),
  );

test('deux sessions Claude : chacune bloque et débloque sa propre tâche, quelle que soit la tâche active', () => {
  let s = twoSessions();
  assert.deepEqual([linkOf(s, 's1')?.taskId, linkOf(s, 's2')?.taskId], ['t1', 't2']);
  const s2 = report('s2', 'running', T0 + MIN);
  s = reducer(s, sync(T0 + 3 * MIN, report('s1', 'blocked', T0 + 3 * MIN, T0), s2));
  assert.deepEqual(gens(s), ['blocked', 'running', undefined]);
  assert.equal(nextTask(s, T0)?.id, 't1');
  s = reducer(s, sync(T0 + 4 * MIN, report('s1', 'running', T0 + 4 * MIN, T0), s2));
  assert.deepEqual(gens(s), ['running', 'running', undefined]);
  assert.equal(reducer(s, sync(T0 + 5 * MIN, report('s1', 'running', T0 + 4 * MIN, T0), s2)), s, 'rien de nouveau : même état');
  const reloaded = migrateState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(gens(reducer(reloaded, sync(T0 + 6 * MIN, report('s2', 'review', T0 + 6 * MIN, T0 + MIN)))), ['running', 'review', undefined]);
});

test('nouvelle session : la tâche tout juste confiée à l’IA passe avant la tâche active', () => {
  const s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TASK_DELEGATE', now: T0 }, sync(T0 + MIN, report('s1', 'running', T0 + MIN)));
  assert.equal(s.timer.activeTaskId, 't2');
  assert.equal(linkOf(s, 's1')?.taskId, 't1');
});

test('nouvelle session sans tâche évidente : à rattacher, puis rattachée à la main avec son temps réel', () => {
  let s = run(twoSessions(), sync(T0 + 5 * MIN, report('s3', 'running', T0 + 5 * MIN)));
  assert.equal(linkOf(s, 's3')?.status, 'pending');
  s = reducer(s, { type: 'AI_LINK', sessionId: 's3', taskId: 't3', now: T0 + 8 * MIN });
  assert.equal(s.tasks[2].generation?.changedAt, new Date(T0 + 5 * MIN).toISOString());
  const old = reducer(fresh(), sync(T0, report('vieux', 'running', T0 - 24 * 60 * MIN), report('fini', 'ended', T0)));
  assert.equal(old.aiLinks.filter((l) => l.status === 'pending').length, 0);
});

test('mauvais rattachement corrigé : la génération change de tâche, l’ancienne est libérée', () => {
  const s = reducer(twoSessions(), { type: 'AI_LINK', sessionId: 's2', taskId: 't3', now: T0 + 2 * MIN });
  assert.deepEqual(gens(s), ['running', undefined, 'running']);
  assert.equal(s.sessions.filter((x) => x.kind === 'ai').length, 0);
});

test('suivi arrêté : la session ne revient pas ; session fermée : reste à relire', () => {
  const stopped = run(
    twoSessions(),
    { type: 'GENERATION_SET', id: 't1', state: null, now: T0 + 2 * MIN },
    sync(T0 + 3 * MIN, report('s1', 'running', T0 + 3 * MIN)),
  );
  assert.deepEqual(gens(stopped), [undefined, 'running', undefined]);
  const closed = reducer(twoSessions(), sync(T0 + 3 * MIN, report('s1', 'ended', T0 + 3 * MIN, T0)));
  assert.deepEqual(gens(closed), ['review', 'running', undefined]);
  const reviewed = run(closed, { type: 'GENERATION_REVIEW', id: 't1', now: T0 + 4 * MIN }, sync(T0 + 5 * MIN, report('s1', 'running', T0 + 5 * MIN)));
  assert.equal(gens(reviewed)[0], 'running', 'session reprise : même tâche');
});

test('tâche terminée : un nouveau prompt de la même session va à la tâche active', () => {
  let s = run(twoSessions(), sync(T0 + 2 * MIN, report('s2', 'review', T0 + 2 * MIN, T0 + MIN)), { type: 'TASK_TOGGLE_DONE', id: 't2', now: T0 + 3 * MIN });
  s = run(s, { type: 'TASK_SELECT', id: 't3', now: T0 + 3 * MIN }, sync(T0 + 4 * MIN, report('s2', 'running', T0 + 4 * MIN)));
  assert.equal(linkOf(s, 's2')?.taskId, 't3');
});

// --- Messagerie ---

const reading = () => reducer(fresh(), { type: 'MEETING_START', kind: 'messages', label: '', now: T0 });
const recorded = (s: AppState, kind: string) => s.sessions.filter((x) => x.kind === kind && x.startTime >= new Date(T0).toISOString()).map((x) => x.duration / 60);

test('messagerie : met le focus en pause et compte son temps à part', () => {
  let s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  s = run(s, { type: 'MEETING_START', kind: 'messages', label: '', now: T0 + 5 * MIN }, { type: 'MEETING_STOP', now: T0 + 12 * MIN });
  assert.deepEqual([recorded(s, 'focus'), recorded(s, 'messages')], [[5], [7]]);
  assert.equal(s.sessions[0].taskTitle, 'Messagerie');
  assert.equal(todayStats(s, T0 + 12 * MIN).messages, 7 * 60);
  assert.equal(migrateState(JSON.parse(JSON.stringify(s))).sessions[0].kind, 'messages');
});

test('messagerie : question après 10 min, reposée après 10 min avec ou sans réponse', () => {
  let s = reading();
  assert.equal(messagesCheckDue(s, T0 + 10 * MIN - 1), false);
  assert.equal(messagesCheckDue(s, T0 + 10 * MIN), true);
  s = reducer(s, { type: 'MESSAGES_ASK', now: T0 + 10 * MIN });
  assert.equal(messagesCheckDue(s, T0 + 10 * MIN), false, 'une seule notification');
  const ignored = reducer(s, { type: 'MESSAGES_ASK', now: T0 + 20 * MIN });
  assert.equal(ignored.meeting?.askedAt, new Date(T0 + 10 * MIN).toISOString(), 'heure de la première question');
  assert.deepEqual(recorded(reducer(ignored, { type: 'MEETING_STOP', now: Date.parse(ignored.meeting!.askedAt!) }), 'messages'), [10]);
  const yes = reducer(s, { type: 'MESSAGES_CONTINUE', now: T0 + 12 * MIN });
  assert.equal(yes.meeting?.askedAt, undefined);
  assert.deepEqual([messagesCheckDue(yes, T0 + 21 * MIN), messagesCheckDue(yes, T0 + 22 * MIN)], [false, true]);
  const reopened = reducer(migrateState(JSON.parse(JSON.stringify(reading()))), { type: 'MESSAGES_ASK', now: T0 + 300 * MIN });
  assert.equal(reopened.meeting?.askedAt, new Date(T0 + 10 * MIN).toISOString(), 'application fermée entre-temps');
});

test('messagerie : jamais de question en réunion ni si le délai vaut 0', () => {
  const meeting = reducer(fresh(), { type: 'MEETING_START', label: '', now: T0 });
  assert.equal(messagesCheckDue(meeting, T0 + 60 * MIN), false);
  assert.equal(messagesCheckDue(reducer(reading(), { type: 'SETTINGS_UPDATE', patch: { messagesCheckMinutes: 0 } }), T0 + 60 * MIN), false);
});

test('passer de la messagerie à une réunion enregistre la première', () => {
  const s = reducer(reading(), { type: 'MEETING_START', label: '', now: T0 + 4 * MIN });
  assert.equal(s.meeting?.kind, 'meeting');
  assert.deepEqual(recorded(s, 'messages'), [4]);
});

// --- Terminer une tâche en plein focus ---

const focusing = (elapsed: number, ...before: Parameters<typeof reducer>[1][]) => {
  const s = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 }, ...before);
  return reducer(s, { type: 'TASK_NEXT', now: T0 + elapsed });
};

test('terminer avec moins d’une pause de focus restante : la pause démarre, le Pomodoro va à la tâche terminée', () => {
  const s = focusing(21 * MIN); // reste 4 min, pause de 5 min
  assert.equal(s.timer.mode, TimerMode.BREAK);
  assert.equal(s.timer.endAt, T0 + 26 * MIN, 'pause complète');
  assert.equal(s.timer.activeTaskId, 't2');
  assert.equal(s.timer.cyclesSinceLongBreak, 1);
  assert.deepEqual(s.tasks.map((t) => t.completed_cycles), [1, 0, 0]);
  const focus = s.sessions.filter((x) => x.kind === 'focus');
  assert.deepEqual(focus.map((x) => [x.taskId, x.duration, x.completedPomodoro]), [['t1', 21 * 60, true]]);
  const after = reducer(s, { type: 'TIMER_COMPLETE', now: T0 + 26 * MIN });
  assert.deepEqual([after.timer.mode, after.timer.sessionTaskId, after.timer.endAt], [TimerMode.WORK, 't2', T0 + 51 * MIN]);
  assert.equal(after.tasks[1].completed_cycles, 0);
});

test('terminer avec au moins une pause de focus restante : le focus continue', () => {
  const s = focusing(20 * MIN); // reste exactement 5 min
  assert.deepEqual([s.timer.mode, s.timer.endAt, s.timer.sessionTaskId], [TimerMode.WORK, T0 + 25 * MIN, 't2']);
  assert.equal(s.sessions[0].completedPomodoro, undefined);
});

test('fin de focus anticipée : pause longue au bon moment, et sans autre tâche à faire', () => {
  const almost = fresh();
  const s = run(
    { ...almost, tasks: [almost.tasks[0]], timer: { ...almost.timer, cyclesSinceLongBreak: 3 } },
    { type: 'TASK_SELECT', id: 't1', now: T0 },
    { type: 'TIMER_START', now: T0 },
    { type: 'TASK_NEXT', now: T0 + 23 * MIN },
  );
  assert.deepEqual([s.timer.mode, s.timer.cyclesSinceLongBreak, s.timer.activeTaskId], [TimerMode.LONG_BREAK, 0, null]);
  assert.equal(s.timer.endAt, T0 + 38 * MIN);
});

test('cocher la tâche en fin de focus : pause si une tâche IA attend, sinon simple arrêt du minuteur', () => {
  const start = run(fresh(), { type: 'TASK_SELECT', id: 't1', now: T0 }, { type: 'TIMER_START', now: T0 });
  const check = { type: 'TASK_TOGGLE_DONE', id: 't1', now: T0 + 22 * MIN } as const;
  const waiting = run(start, { type: 'GENERATION_SET', id: 't3', state: 'blocked', now: T0 + MIN }, check);
  assert.deepEqual([waiting.timer.mode, waiting.timer.activeTaskId], [TimerMode.BREAK, 't3']);
  assert.equal(waiting.tasks[2].generation?.state, 'blocked');
  const alone = reducer(start, check);
  assert.deepEqual([alone.timer.mode, alone.timer.endAt], [TimerMode.WORK, null]);
});
