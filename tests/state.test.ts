import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState, TaskStatus, TimerMode } from '../src/types.ts';
import { dayInView, migrateState, nextTask, planReminderDue, reducer, remainingSeconds, splitByDay, suggestedForDay, todayStats } from '../src/state.ts';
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
