import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronLeft, ChevronRight, FileSpreadsheet } from 'lucide-react';
import { Project, WorkSession } from '../types';
import { buildTimesheet, exportTimesheetCSV, TimesheetGrouping } from '../utils/export';
import { addDays, formatHoursFr, localDateKey, startOfWeek } from '../utils/time';

interface Props {
  sessions: WorkSession[];
  projects: Project[];
  now: number;
  onExport: (result: Promise<boolean>) => void;
}

export function Timesheet({ sessions, projects, now, onExport }: Props) {
  const [weekOffset, setWeekOffset] = useState(0);
  const [grouping, setGrouping] = useState<TimesheetGrouping>('us');
  const monday = addDays(startOfWeek(new Date(now)), weekOffset * 7);

  const allDays = Array.from({ length: 7 }, (_, i) => localDateKey(addDays(monday, i)));
  const fullRows = useMemo(
    () => buildTimesheet(sessions, allDays, grouping, projects),
    [sessions, allDays.join(), grouping, projects], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Le week-end n'est affiché que s'il contient des données.
  const weekendUsed = fullRows.some((r) => r.perDay[allDays[5]] || r.perDay[allDays[6]]);
  const days = weekendUsed ? allDays : allDays.slice(0, 5);
  const rows = fullRows;
  const total = rows.reduce((a, r) => a + r.total, 0);
  const today = localDateKey(now);

  const fmt = (s: number) => (s ? formatHoursFr(s) : '–');
  const sunday = addDays(monday, 6);

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button onClick={() => setWeekOffset((w) => w - 1)} className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800" aria-label="Semaine précédente">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-medium tabular-nums">
            {monday.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} –{' '}
            {sunday.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })}
          </span>
          <button onClick={() => setWeekOffset((w) => w + 1)} className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800" aria-label="Semaine suivante">
            <ChevronRight className="w-4 h-4" />
          </button>
          {weekOffset !== 0 && (
            <button onClick={() => setWeekOffset(0)} className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 hover:text-zinc-300 ml-1">
              Cette semaine
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
        {projects.length > 0 && (
          <div className="flex bg-zinc-900 rounded-lg p-1" role="group" aria-label="Regroupement">
            {(
              [
                ['us', 'Par US'],
                ['project', 'Par projet'],
              ] as [TimesheetGrouping, string][]
            ).map(([id, name]) => (
              <button
                key={id}
                onClick={() => setGrouping(id)}
                className={`px-2.5 py-1 text-[10px] font-bold rounded-md ${grouping === id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => onExport(exportTimesheetCSV(rows, days))}
          disabled={rows.length === 0}
          className="flex items-center gap-2 text-xs font-medium text-zinc-400 hover:text-zinc-50 transition-colors px-3 py-1.5 rounded-full border border-zinc-800 hover:border-zinc-700 disabled:opacity-40"
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          Exporter (CSV)
        </button>
        </div>
      </div>

      <div className="overflow-x-auto bg-zinc-900/30 border border-zinc-800 rounded-2xl">
        <table className="w-full text-xs tabular-nums">
          <thead>
            <tr className="text-zinc-500 border-b border-zinc-800">
              <th className="text-left font-bold uppercase tracking-widest text-[10px] p-3">Activité</th>
              {days.map((d) => (
                <th key={d} className={`p-3 font-medium text-right ${d === today ? 'text-emerald-400' : ''}`}>
                  {new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit' })}
                </th>
              ))}
              <th className="p-3 text-right font-bold">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-zinc-800/50 last:border-0">
                <td className={`p-3 max-w-[180px] truncate ${r.isMeeting ? 'text-amber-400' : 'text-zinc-200'}`} title={r.label}>
                  {r.label}
                </td>
                {days.map((d) => (
                  <td key={d} className="p-3 text-right text-zinc-400">
                    {fmt(r.perDay[d] ?? 0)}
                  </td>
                ))}
                <td className="p-3 text-right font-bold">{fmt(r.total)}</td>
              </tr>
            ))}
            {rows.length > 0 && (
              <tr className="border-t border-zinc-700 font-bold">
                <td className="p-3">Total</td>
                {days.map((d) => (
                  <td key={d} className="p-3 text-right">
                    {fmt(rows.reduce((a, r) => a + (r.perDay[d] ?? 0), 0))}
                  </td>
                ))}
                <td className="p-3 text-right text-emerald-400">{fmt(total)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {rows.length === 0 && <p className="text-center text-sm text-zinc-600 py-10">Aucune session cette semaine.</p>}
      </div>
      <p className="text-[10px] text-zinc-600">
        Durées en heures décimales, hors pauses et temps IA, regroupées par US (ou tâche hors groupe) ou par projet. Une session qui passe minuit est répartie sur les deux jours. Les sessions peuvent être corrigées dans l'onglet Historique.
      </p>
    </motion.div>
  );
}
