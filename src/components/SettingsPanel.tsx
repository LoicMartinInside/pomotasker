import { ReactNode, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { FolderOpen, Play, Plus, Trash2 } from 'lucide-react';
import { logError, native } from '../native';
import { Action } from '../state';
import { Project, Settings, SoundId, TaskTemplate, ThemeId } from '../types';
import { ShortcutSettings } from './ShortcutSettings';
import { playSound, SOUNDS } from '../utils/alerts';

interface Props {
  settings: Settings;
  templates: TaskTemplate[];
  projects: Project[];
  dispatch: (a: Action) => void;
  onCaptureShortcut: (capturing: boolean) => void;
}

const label = 'text-[10px] font-bold uppercase tracking-widest text-zinc-500';
const input =
  'w-full bg-zinc-800 border border-zinc-700 rounded-xl px-4 py-2 focus:outline-none focus:border-emerald-500/50 transition-colors';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="p-6 border-t border-zinc-800 first:border-t-0 space-y-4">
      <h3 className="text-xs font-bold uppercase tracking-widest text-zinc-300">{title}</h3>
      {children}
    </div>
  );
}

function NumberField(props: { title: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="space-y-2">
      <label className={label}>{props.title}</label>
      <input
        type="number"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => {
          const v = parseInt(e.target.value, 10);
          if (Number.isFinite(v)) props.onChange(Math.min(props.max, Math.max(props.min, v)));
        }}
        className={input}
      />
    </div>
  );
}

function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex items-center gap-3 text-sm text-zinc-300 select-none ${props.disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
        className="w-4 h-4 accent-emerald-500"
      />
      {props.children}
    </label>
  );
}

/** Saisie des étapes : texte libre, appliqué à la sortie du champ pour ne pas gêner la frappe. */
function StagesField({ template, dispatch }: { template: TaskTemplate; dispatch: (a: Action) => void }) {
  const [draft, setDraft] = useState(template.stages.join(', '));
  return (
    <textarea
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const stages = draft
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        dispatch({ type: 'TEMPLATE_UPDATE', id: template.id, patch: { stages } });
        setDraft(stages.join(', '));
      }}
      className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-emerald-500/30 min-h-[60px]"
      placeholder="Ex : Analyse, Dev, Test…"
    />
  );
}

export function SettingsPanel({ settings, templates, projects, dispatch, onCaptureShortcut }: Props) {
  const set = (patch: Partial<Settings>) => dispatch({ type: 'SETTINGS_UPDATE', patch });
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [systemError, setSystemError] = useState<string | null>(null);
  useEffect(() => {
    native.getAutostart().then(setAutostart, logError('Lancement automatique indisponible'));
  }, []);
  const [newProject, setNewProject] = useState('');
  const ticketWarning =
    settings.ticketUrlTemplate && !/^https?:\/\/.+\{id\}/i.test(settings.ticketUrlTemplate.trim())
      ? "L'URL doit commencer par http(s):// et contenir {id}."
      : null;

  return (
    <motion.section
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      className="overflow-hidden mb-8 bg-zinc-900/30 border border-zinc-800 rounded-2xl"
    >
      <Section title="Minuteur">
        <div className="grid grid-cols-2 gap-6">
          <NumberField title="Focus (min)" value={settings.workDuration} min={1} max={180} onChange={(v) => set({ workDuration: v })} />
          <NumberField title="Pause courte (min)" value={settings.breakDuration} min={1} max={60} onChange={(v) => set({ breakDuration: v })} />
          <div className="col-span-2">
            <Toggle checked={settings.longBreakEnabled} onChange={(v) => set({ longBreakEnabled: v })}>
              Pause longue après plusieurs Pomodoros
            </Toggle>
          </div>
          {settings.longBreakEnabled && (
            <>
              <NumberField title="Pause longue (min)" value={settings.longBreakDuration} min={1} max={120} onChange={(v) => set({ longBreakDuration: v })} />
              <NumberField title="Tous les … Pomodoros" value={settings.longBreakInterval} min={2} max={12} onChange={(v) => set({ longBreakInterval: v })} />
            </>
          )}
          <NumberField title="Objectif quotidien (0 = aucun)" value={settings.dailyGoal} min={0} max={30} onChange={(v) => set({ dailyGoal: v })} />
          <NumberField title="Générations IA simultanées (0 = sans limite)" value={settings.maxGenerations} min={0} max={20} onChange={(v) => set({ maxGenerations: v })} />
          <NumberField title="Relance messagerie (min, 0 = jamais)" value={settings.messagesCheckMinutes} min={0} max={120} onChange={(v) => set({ messagesCheckMinutes: v })} />
        </div>
      </Section>

      <Section title="Sons et notifications">
        <Toggle checked={settings.soundEnabled} onChange={(v) => set({ soundEnabled: v })}>
          Signal sonore en fin de phase
        </Toggle>
        {settings.soundEnabled && (
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={settings.soundId}
              onChange={(e) => {
                const id = e.target.value as SoundId;
                set({ soundId: id });
                playSound(id, settings.volume);
              }}
              className="bg-zinc-800 border border-zinc-700 rounded-xl px-3 py-2 text-sm focus:outline-none"
              aria-label="Son"
            >
              {SOUNDS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              Volume
              <input
                type="range"
                min={0}
                max={100}
                value={settings.volume}
                onChange={(e) => set({ volume: parseInt(e.target.value, 10) })}
                onPointerUp={() => playSound(settings.soundId, settings.volume)}
                className="accent-emerald-500"
              />
              <span className="tabular-nums w-8">{settings.volume}%</span>
            </label>
            <button
              onClick={() => playSound(settings.soundId, settings.volume)}
              className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
              title="Écouter"
              aria-label="Écouter le son"
            >
              <Play className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <Toggle checked={settings.notificationsEnabled} onChange={(v) => set({ notificationsEnabled: v })}>
          Notifications système en fin de phase
        </Toggle>
        <Toggle checked={settings.aiNotifications} onChange={(v) => set({ aiNotifications: v })}>
          Me prévenir quand une session Claude Code attend ma réponse
        </Toggle>
      </Section>

      <Section title="Application">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle
            checked={settings.planReminder}
            onChange={(v) => dispatch({ type: 'PLAN_REMINDER_SET', enabled: v, now: Date.now() })}
          >
            Me rappeler de planifier ma journée à
          </Toggle>
          {/* Enregistré en quittant le champ : les heures intermédiaires de la saisie sont ignorées. */}
          <input
            key={settings.planReminderTime}
            type="time"
            defaultValue={settings.planReminderTime}
            disabled={!settings.planReminder}
            onBlur={(e) => {
              const time = e.target.value;
              if (!time) e.target.value = settings.planReminderTime;
              else if (time !== settings.planReminderTime) dispatch({ type: 'PLAN_REMINDER_SET', time, now: Date.now() });
            }}
            className="bg-zinc-800 border border-zinc-700 rounded-xl px-3 py-1.5 text-sm focus:outline-none focus:border-emerald-500/50 disabled:opacity-40"
            aria-label="Heure du rappel"
          />
        </div>
        <Toggle checked={settings.closeToTray} onChange={(v) => set({ closeToTray: v })}>
          Garder PomoTasker actif dans la zone de notification à la fermeture
        </Toggle>
        <Toggle
          checked={autostart === true}
          disabled={autostart === null}
          onChange={async (v) => {
            setSystemError(null);
            try {
              await native.setAutostart(v);
              setAutostart(v);
            } catch (e) {
              setSystemError(`Lancement automatique non modifié : ${String(e)}`);
            }
          }}
        >
          Lancer à l'ouverture de session
        </Toggle>
        <button
          onClick={() => native.openDataDir().catch((e) => setSystemError(`Ouverture impossible : ${String(e)}`))}
          className="inline-flex items-center gap-2 text-xs text-zinc-400 hover:text-zinc-200"
        >
          <FolderOpen className="w-3.5 h-3.5" /> Ouvrir le dossier des données et des copies quotidiennes
        </button>
        {systemError && <p className="text-xs text-red-400">{systemError}</p>}
      </Section>

      <Section title="Raccourcis clavier">
        <ShortcutSettings shortcuts={settings.shortcuts} onChange={(shortcuts) => set({ shortcuts })} onCapture={onCaptureShortcut} />
        <Toggle checked={settings.globalShortcut} onChange={(v) => set({ globalShortcut: v })}>
          Activer les raccourcis « Partout », depuis n'importe quelle application
        </Toggle>
      </Section>

      <Section title="Affichage">
        <div className="flex flex-wrap items-center gap-3">
          <span className={label}>Thème</span>
          {(
            [
              ['dark', 'Sombre'],
              ['light', 'Clair'],
              ['system', 'Système'],
            ] as [ThemeId, string][]
          ).map(([id, name]) => (
            <button
              key={id}
              onClick={() => set({ theme: id })}
              className={`px-3 py-1.5 text-xs rounded-lg border ${
                settings.theme === id ? 'border-emerald-500 text-emerald-500' : 'border-zinc-700 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
        <Toggle checked={settings.autoPip} onChange={(v) => set({ autoPip: v })}>
          Ouvrir la mini-fenêtre au démarrage d'un focus
        </Toggle>
        <div className="space-y-2">
          <label className={label}>URL des tickets (lien depuis les groupes)</label>
          <input
            type="url"
            value={settings.ticketUrlTemplate}
            onChange={(e) => set({ ticketUrlTemplate: e.target.value })}
            placeholder="https://jira.exemple.fr/browse/US-{id}"
            className={input + ' text-sm'}
          />
          {ticketWarning && <p className="text-xs text-amber-400">{ticketWarning}</p>}
        </div>
      </Section>

      <Section title="Projets">
        <div className="space-y-2">
          {projects.map((p) => (
            <div key={p.id} className="flex items-center gap-3">
              <input
                type="color"
                value={p.color}
                onChange={(e) => dispatch({ type: 'PROJECT_UPDATE', id: p.id, patch: { color: e.target.value } })}
                className="w-8 h-8 rounded-lg bg-transparent border-0 cursor-pointer"
                aria-label={`Couleur du projet ${p.name}`}
              />
              <input
                value={p.name}
                onChange={(e) => dispatch({ type: 'PROJECT_UPDATE', id: p.id, patch: { name: e.target.value } })}
                className="flex-grow bg-transparent text-sm focus:outline-none border-b border-transparent focus:border-zinc-600"
              />
              <button
                onClick={async () => {
                  if (await native.confirm(`Supprimer le projet « ${p.name} » ? Les tâches seront conservées, sans projet.`, 'Supprimer'))
                    dispatch({ type: 'PROJECT_DELETE', id: p.id });
                }}
                className="text-zinc-500 hover:text-red-400"
                aria-label="Supprimer le projet"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            dispatch({ type: 'PROJECT_ADD', name: newProject });
            setNewProject('');
          }}
          className="flex gap-2"
        >
          <input
            value={newProject}
            onChange={(e) => setNewProject(e.target.value)}
            placeholder="Nouveau projet (ex : client, produit…)"
            className={input + ' text-sm'}
          />
          <button
            type="submit"
            disabled={!newProject.trim()}
            className="px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-40"
            aria-label="Ajouter le projet"
          >
            <Plus className="w-4 h-4" />
          </button>
        </form>
      </Section>

      <Section title="Modèles de tâches">
        <div className="flex justify-end -mt-8">
          <button
            onClick={() => dispatch({ type: 'TEMPLATE_ADD' })}
            className="text-[10px] font-bold uppercase tracking-widest text-emerald-500 hover:text-emerald-400 flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> Ajouter
          </button>
        </div>
        <div className="space-y-4">
          {templates.map((template) => (
            <div key={template.id} className="p-4 bg-zinc-800/50 border border-zinc-700 rounded-xl space-y-3">
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={template.name}
                  onChange={(e) => dispatch({ type: 'TEMPLATE_UPDATE', id: template.id, patch: { name: e.target.value } })}
                  className="flex-grow bg-transparent font-bold text-sm focus:outline-none border-b border-transparent focus:border-zinc-600"
                  placeholder="Nom du modèle"
                />
                <button
                  onClick={() => dispatch({ type: 'TEMPLATE_DELETE', id: template.id })}
                  className="text-zinc-500 hover:text-red-400 disabled:opacity-30 disabled:cursor-not-allowed"
                  disabled={templates.length <= 1}
                  title="Supprimer le modèle"
                  aria-label="Supprimer le modèle"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-2">
                <label className="text-[9px] font-bold uppercase tracking-widest text-zinc-600">Sous-tâches (séparées par des virgules)</label>
                <StagesField template={template} dispatch={dispatch} />
              </div>
            </div>
          ))}
        </div>
      </Section>
    </motion.section>
  );
}
