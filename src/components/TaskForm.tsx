import { RefObject, useState } from 'react';
import { CalendarDays, Layers, Plus } from 'lucide-react';
import { Action } from '../state';
import { Project, TaskTemplate } from '../types';

interface Props {
  templates: TaskTemplate[];
  projects: Project[];
  /** Projet présélectionné (filtre actif). */
  defaultProjectId: string | null;
  selectedTemplateId: string;
  dispatch: (a: Action) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  placeholder: string;
}

export function TaskForm({ templates, projects, defaultProjectId, selectedTemplateId, dispatch, inputRef, placeholder }: Props) {
  const [title, setTitle] = useState('');
  const [estimate, setEstimate] = useState(1);
  const [usId, setUsId] = useState('');
  // null = suivre le filtre projet actif ; '' = explicitement sans projet.
  const [projectId, setProjectId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState('');
  // Le filtre projet actif sert de valeur par défaut.
  const effectiveProject = projectId ?? defaultProjectId ?? '';
  const selected = templates.find((t) => t.id === selectedTemplateId) ?? templates[0];

  const addGroup = () => {
    if (!usId.trim()) return;
    dispatch({ type: 'TASK_ADD_GROUP', usId, now: Date.now(), projectId: effectiveProject || undefined });
    setUsId('');
  };

  return (
    <section className="mb-12 space-y-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          dispatch({
            type: 'TASK_ADD',
            title,
            estimated: estimate,
            now: Date.now(),
            projectId: effectiveProject || undefined,
            dueDate: dueDate || undefined,
          });
          setTitle('');
          setEstimate(1);
          setDueDate('');
        }}
        className="flex flex-col gap-4"
      >
        <input
          ref={inputRef}
          type="text"
          placeholder={placeholder}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full bg-zinc-900 border border-zinc-800 rounded-2xl px-6 py-4 focus:outline-none focus:border-emerald-500/50 transition-colors text-lg"
        />
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-3 bg-zinc-900 border border-zinc-800 rounded-2xl px-4 py-2">
            <span className="text-xs font-bold text-zinc-500 uppercase">Pomodoros estimés</span>
            <input
              type="number"
              min={1}
              max={20}
              value={estimate}
              onChange={(e) => setEstimate(Math.min(20, Math.max(1, parseInt(e.target.value, 10) || 1)))}
              className="bg-transparent w-12 text-center font-bold focus:outline-none"
            />
          </div>
          <label
            className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-2xl px-3 py-2 text-xs text-zinc-500"
            title="Échéance (optionnelle)"
          >
            <CalendarDays className="w-4 h-4" />
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="bg-transparent text-zinc-300 focus:outline-none"
              aria-label="Échéance"
            />
          </label>
          </div>
          <button
            type="submit"
            disabled={!title.trim()}
            className="bg-zinc-100 text-zinc-950 font-bold px-6 py-3 rounded-2xl hover:bg-zinc-50 transition-all flex items-center gap-2 active:scale-95 disabled:opacity-50"
          >
            <Plus className="w-5 h-5" />
            Ajouter
          </button>
        </div>
      </form>

      <div className="flex items-center gap-4 pt-4 border-t border-zinc-900">
        <div className="flex-grow flex gap-2 flex-wrap">
          {projects.length > 0 && (
            <select
              value={effectiveProject}
              onChange={(e) => setProjectId(e.target.value)}
              className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm focus:outline-none text-zinc-300"
              aria-label="Projet des nouvelles tâches"
              title="Projet appliqué aux nouvelles tâches et aux groupes"
            >
              <option value="">Sans projet</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <select
            value={selectedTemplateId}
            onChange={(e) => dispatch({ type: 'TEMPLATE_SELECT', id: e.target.value })}
            className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-blue-500/50 text-zinc-300"
            aria-label="Modèle de groupe"
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="ID (ex : 4587)"
            value={usId}
            onChange={(e) => setUsId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addGroup();
              }
            }}
            className="flex-grow min-w-[120px] bg-zinc-900/50 border border-zinc-800 rounded-xl px-4 py-2 focus:outline-none focus:border-blue-500/50 transition-colors text-sm"
          />
        </div>
        <button
          onClick={addGroup}
          disabled={!usId.trim() || !selected || selected.stages.length === 0}
          className="bg-blue-600 text-white font-bold px-4 py-2 rounded-xl hover:bg-blue-500 transition-all flex items-center gap-2 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
          title={selected ? `Crée : ${selected.stages.join(', ')}` : undefined}
        >
          <Layers className="w-4 h-4" />
          Créer le groupe
        </button>
      </div>
    </section>
  );
}
