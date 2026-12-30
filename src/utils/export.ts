import { AppState, Project, WorkSession } from '../types';
import { splitByDay, taskLabel } from '../state';
import { native } from '../native';
import { formatHoursFr, localDateKey, formatTimeHM } from './time';

/** Cellule CSV (séparateur « ; » pour Excel en français). */
function cell(value: string | number): string {
  const s = String(value);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: (string | number)[][]): string {
  // BOM UTF-8 pour qu'Excel lise correctement les accents.
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
}

const stamp = () => localDateKey();

/** Sauvegarde complète, réimportable depuis l'interface. */
export function exportJSON(state: AppState): Promise<boolean> {
  return native.exportFile(
    `pomotasker_sauvegarde_${stamp()}.json`,
    JSON.stringify({ ...state, exportedAt: new Date().toISOString() }, null, 2),
  );
}

/** Export détaillé : une ligne par session (focus, réunion, pause ou IA), puis les tâches. */
export function exportCSV(state: AppState): Promise<boolean> {
  const rows: (string | number)[][] = [
    ['Type', 'Date', 'Début', 'Fin', 'Durée (h)', 'Durée (min)', 'Tâche / libellé', 'US', 'Projet', 'Pomodoro complet'],
  ];
  const projectName = (id?: string) => state.projects.find((p) => p.id === id)?.name ?? '';
  const KIND = { focus: 'Focus', meeting: 'Réunion', messages: 'Messagerie', break: 'Pause', ai: 'IA' } as const;
  for (const s of [...state.sessions].reverse()) {
    rows.push([
      KIND[s.kind],
      localDateKey(s.startTime),
      formatTimeHM(s.startTime),
      formatTimeHM(s.endTime),
      formatHoursFr(s.duration),
      Math.round(s.duration / 60),
      s.taskTitle,
      s.usId ? `${s.templateName ?? ''}-${s.usId}` : '',
      projectName(s.projectId),
      s.completedPomodoro ? 'oui' : '',
    ]);
  }
  rows.push([]);
  rows.push(['Tâche', 'US', 'Projet', 'Échéance', 'Statut', 'Pomodoros estimés', 'Pomodoros réalisés', 'Créée le', 'Démarrée le', 'Terminée le']);
  for (const t of state.tasks) {
    rows.push([
      taskLabel(t),
      t.usId ?? '',
      projectName(t.projectId),
      t.dueDate ?? '',
      { TODO: 'À faire', IN_PROGRESS: 'En cours', DONE: 'Terminée' }[t.status],
      t.estimated,
      t.completed_cycles,
      t.created_at ? localDateKey(t.created_at) : '',
      t.started_at ? localDateKey(t.started_at) : '',
      t.finished_at ? localDateKey(t.finished_at) : '',
    ]);
  }
  return native.exportFile(`pomotasker_export_${stamp()}.csv`, toCsv(rows));
}

export interface TimesheetRow {
  key: string;
  label: string;
  /** Réunions ou messagerie, affichées après les tâches. */
  isMeeting: boolean;
  perDay: Record<string, number>; // secondes
  total: number;
}

export type TimesheetGrouping = 'us' | 'project';

/**
 * Agrège le temps de travail (focus, réunions et messagerie, hors pauses et générations IA) par jour,
 * par US / tâche isolée ou par projet. Les sessions qui passent minuit sont réparties.
 */
export function buildTimesheet(
  sessions: WorkSession[],
  days: string[],
  grouping: TimesheetGrouping = 'us',
  projects: Project[] = [],
): TimesheetRow[] {
  const daySet = new Set(days);
  const rows = new Map<string, TimesheetRow>();
  for (const s of sessions) {
    if (s.kind === 'break' || s.kind === 'ai') continue;
    let key: string;
    let label: string;
    if (s.kind === 'meeting') {
      key = '__meeting';
      label = 'Réunions';
    } else if (s.kind === 'messages') {
      key = '__messages';
      label = 'Messagerie';
    } else if (grouping === 'project') {
      const project = projects.find((p) => p.id === s.projectId);
      key = project ? `p:${project.id}` : '__none';
      label = project ? project.name : 'Sans projet';
    } else if (s.usId) {
      key = `us:${s.templateName ?? ''}-${s.usId}`;
      label = `${s.templateName ?? 'US'}-${s.usId}`;
    } else {
      key = `t:${s.taskTitle}`;
      label = s.taskTitle;
    }
    for (const [day, secs] of splitByDay(s)) {
      if (!daySet.has(day)) continue;
      const row = rows.get(key) ?? { key, label, isMeeting: s.kind !== 'focus', perDay: {}, total: 0 };
      row.perDay[day] = (row.perDay[day] ?? 0) + secs;
      row.total += secs;
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => Number(a.isMeeting) - Number(b.isMeeting) || b.total - a.total);
}

export function exportTimesheetCSV(rows: TimesheetRow[], days: string[]): Promise<boolean> {
  const header = ['Activité', ...days, 'Total (h)'];
  const body = rows.map((r) => [r.label, ...days.map((d) => formatHoursFr(r.perDay[d] ?? 0)), formatHoursFr(r.total)]);
  const totals = ['Total', ...days.map((d) => formatHoursFr(rows.reduce((a, r) => a + (r.perDay[d] ?? 0), 0))), formatHoursFr(rows.reduce((a, r) => a + r.total, 0))];
  return native.exportFile(`pomotasker_feuille_de_temps_${days[0]}.csv`, toCsv([header, ...body, totals]));
}
