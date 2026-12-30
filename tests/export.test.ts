import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTimesheet } from '../src/utils/export.ts';
import { WorkSession } from '../src/types.ts';

const at = (h: string) => new Date(`2026-11-20T${h}:00`).toISOString();
const session = (p: Partial<WorkSession>): WorkSession => ({
  id: crypto.randomUUID(),
  kind: 'focus',
  taskTitle: 'x',
  startTime: at('09:00'),
  endTime: at('09:25'),
  duration: 1500,
  ...p,
});

const sessions: WorkSession[] = [
  session({ usId: '1001', templateName: 'User Story', projectId: 'p1' }),
  session({ usId: '1001', templateName: 'User Story', projectId: 'p1', startTime: at('10:00'), endTime: at('10:30'), duration: 1800 }),
  session({ taskTitle: 'Revue', startTime: at('11:00'), endTime: at('11:15'), duration: 900 }),
  session({ kind: 'meeting', taskTitle: 'Daily', startTime: at('09:30'), endTime: at('09:45'), duration: 900 }),
  session({ kind: 'messages', taskTitle: 'Messagerie', startTime: at('08:00'), endTime: at('08:10'), duration: 600 }),
  session({ kind: 'ai', taskTitle: 'Revue', startTime: at('09:00'), endTime: at('11:00'), duration: 7200 }),
  session({ kind: 'break', taskTitle: 'Pause', startTime: at('09:25'), endTime: at('09:30'), duration: 300 }),
  session({ usId: '1001', templateName: 'User Story', startTime: at('23:30'), endTime: new Date('2026-11-21T00:30:00').toISOString(), duration: 3600 }),
];

test('feuille de temps par US : pauses et temps IA exclus, réunions en dernier, minuit réparti', () => {
  const rows = buildTimesheet(sessions, ['2026-11-20', '2026-11-21']);
  assert.deepEqual(
    rows.map((r) => [r.label, r.total]),
    [
      ['User Story-1001', 1500 + 1800 + 3600],
      ['Revue', 900],
      ['Réunions', 900],
      ['Messagerie', 600],
    ],
  );
  const us = rows[0];
  assert.equal(us.perDay['2026-11-20'], 1500 + 1800 + 1800);
  assert.equal(us.perDay['2026-11-21'], 1800);
});

test('feuille de temps par projet', () => {
  const rows = buildTimesheet(sessions, ['2026-11-20'], 'project', [{ id: 'p1', name: 'Client A', color: '#10b981' }]);
  assert.deepEqual(
    rows.map((r) => [r.label, r.total]),
    [
      ['Client A', 3300],
      ['Sans projet', 900 + 1800],
      ['Réunions', 900],
      ['Messagerie', 600],
    ],
  );
});

test('feuille de temps : jours hors période ignorés', () => {
  assert.equal(buildTimesheet(sessions, ['2026-11-22']).length, 0);
});
