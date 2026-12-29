import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState, TaskStatus, TimerMode } from '../src/types.ts';
import { migrateState, reducer, remainingSeconds, splitByDay, todayStats } from '../src/state.ts';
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
