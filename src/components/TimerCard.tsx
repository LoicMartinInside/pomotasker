import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Bot, CheckCheck, Mail, Pause, Play, RotateCcw, SkipForward, Target, Users } from 'lucide-react';
import { MeetingState, Task, TimerMode } from '../types';
import { GenerationCounts, generationSummary, taskLabel } from '../state';
import { Shortcuts, withShortcut } from '../shortcuts';
import { formatClock, formatTimeHM } from '../utils/time';

const MODE_LABEL: Record<TimerMode, string> = {
  [TimerMode.WORK]: 'Focus',
  [TimerMode.BREAK]: 'Pause courte',
  [TimerMode.LONG_BREAK]: 'Pause longue',
};

/** Données affichées, sérialisables : elles sont aussi envoyées à la mini-fenêtre. */
export interface TimerView {
  mode: TimerMode;
  remaining: number;
  total: number;
  running: boolean;
  task?: Task;
  error: string | null;
  meetingElapsed: number | null;
  meetingKind: MeetingState['kind'];
  /** Heure de la question « toujours sur vos messages ? » en attente de réponse. */
  messagesAskedAt: string | null;
  meetingLabel: string;
  workDuration: number;
  cyclesSinceLongBreak: number;
  longBreakInterval: number;
  longBreakEnabled: boolean;
  /** Pomodoros complets aujourd'hui / objectif (objectif 0 = masqué). */
  goal: { done: number; target: number };
  generations: GenerationCounts;
  shortcuts: Shortcuts;
}

interface Props extends TimerView {
  compact: boolean;
  onToggle: () => void;
  onReset: () => void;
  onSkip: () => void;
  /** Termine la tâche en cours et passe à la suivante. */
  onNext: () => void;
  onMeeting: () => void;
  onMessages: () => void;
  onMessagesContinue: () => void;
  /** Termine la messagerie à l'heure de la question. */
  onMessagesStopAsked: () => void;
  onMeetingLabel: (label: string) => void;
}

export function TimerCard(p: Props) {
  const inMeeting = p.meetingElapsed !== null;
  const inMessages = inMeeting && p.meetingKind === 'messages';
  const asking = inMessages && p.messagesAskedAt !== null;
  const answer = `rounded-2xl text-sm font-bold transition-all active:scale-95 ${p.compact ? 'px-2.5 py-2' : 'px-5 py-3'}`;
  const isWork = p.mode === TimerMode.WORK;
  const accent = isWork ? 'bg-emerald-500' : 'bg-blue-500';
  const progress = p.total > 0 ? (p.remaining / p.total) * 100 : 0;
  const goalVisible = p.goal.target > 0;
  // En affichage normal, le bandeau « Générations » donne déjà le détail.
  const generations = p.compact ? generationSummary(p.generations) : '';

  return (
    <section
      className={`${p.compact ? 'p-5 pt-8' : 'p-8 mb-12'} bg-zinc-900/50 border border-zinc-800 rounded-3xl text-center relative overflow-hidden`}
    >
      <div className={`absolute top-0 left-0 w-full ${p.compact ? 'h-2' : 'h-1'} bg-zinc-800`}>
        <motion.div
          className={`h-full ${inMessages ? 'bg-pink-500' : inMeeting ? 'bg-amber-500' : accent}`}
          animate={{ width: inMeeting ? '100%' : `${progress}%` }}
          transition={{ duration: 0.5, ease: 'linear' }}
        />
      </div>

      <div className={`flex justify-center items-center gap-3 ${p.compact ? 'mb-2' : 'mb-6'}`}>
        <span
          className={`text-xs font-bold uppercase tracking-widest px-3 py-1 rounded-full ${
            inMessages
              ? 'bg-pink-500/10 text-pink-500'
              : inMeeting
              ? 'bg-amber-500/10 text-amber-500'
              : isWork
                ? 'bg-emerald-500/10 text-emerald-500'
                : 'bg-blue-500/10 text-blue-500'
          }`}
        >
          {inMessages ? 'Messagerie' : inMeeting ? 'Réunion' : MODE_LABEL[p.mode]}
        </span>
        {p.longBreakEnabled && !inMeeting && !p.compact && (
          <span className="text-[10px] text-zinc-500" title="Pomodoros avant la pause longue">
            {p.cyclesSinceLongBreak}/{p.longBreakInterval}
          </span>
        )}
      </div>

      <div
        className={`${p.compact ? 'text-5xl mb-3' : 'text-8xl mb-6'} font-black tracking-tighter tabular-nums ${
          inMessages ? 'text-pink-400' : inMeeting ? 'text-amber-400' : ''
        }`}
      >
        {formatClock(inMeeting ? p.meetingElapsed! : p.remaining)}
      </div>

      <AnimatePresence mode="wait">
        {p.error ? (
          <motion.div
            key="error"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={`${p.compact ? 'mb-3' : 'mb-6'} text-red-400 flex items-center justify-center gap-2`}
            role="alert"
          >
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="text-sm font-medium">{p.error}</span>
          </motion.div>
        ) : asking ? (
          <motion.p
            key="asking"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={`${p.compact ? 'mb-4' : 'mb-6'} text-sm font-medium text-zinc-200`}
            role="alert"
          >
            Toujours sur vos messages ?
          </motion.p>
        ) : inMeeting ? (
          <motion.div
            key="meeting"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={`${p.compact ? 'mb-3' : 'mb-6'} flex flex-col items-center gap-2`}
          >
            <input
              value={p.meetingLabel}
              onChange={(e) => p.onMeetingLabel(e.target.value)}
              placeholder={inMessages ? 'Libellé (optionnel)' : 'Libellé de la réunion (optionnel)'}
              className="w-full max-w-xs bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-1.5 text-sm text-center focus:outline-none focus:border-zinc-500"
            />
            {!p.compact && (
              <span className={`text-xs ${inMessages ? 'text-pink-500/80' : 'text-amber-500/80'}`}>
                Équivalent focus : <b>{(p.meetingElapsed! / (p.workDuration * 60)).toFixed(1)}</b> Pomodoro(s)
              </span>
            )}
          </motion.div>
        ) : p.task && isWork ? (
          <motion.div
            key="task"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={`${p.compact ? 'mb-3' : 'mb-6'} text-zinc-400 flex items-center justify-center gap-2`}
          >
            <span className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${p.running ? 'animate-pulse' : ''}`} />
            <span className="text-sm font-medium truncate max-w-[260px]" title={taskLabel(p.task)}>
              {taskLabel(p.task)}
            </span>
          </motion.div>
        ) : (
          <div key="empty" className={p.compact ? 'mb-3 h-5' : 'mb-6 h-5'} />
        )}
      </AnimatePresence>

      {asking && (
        <div className="flex items-center justify-center gap-2 flex-wrap">
          <button onClick={p.onMessagesContinue} className={`${answer} bg-pink-500 text-black hover:bg-pink-400`}>
            Oui
          </button>
          <button onClick={p.onMessages} className={`${answer} bg-zinc-800 text-zinc-300 hover:bg-zinc-700`}>
            Non, terminé
          </button>
          <button
            onClick={p.onMessagesStopAsked}
            className={`${answer} bg-zinc-800 text-zinc-300 hover:bg-zinc-700`}
            title="Ne compte que le temps passé avant la question"
          >
            Fini à {formatTimeHM(p.messagesAskedAt!)}
          </button>
        </div>
      )}
      <div className={`items-center justify-center ${p.compact ? 'gap-2' : 'gap-3'} ${asking ? 'hidden' : 'flex'}`}>
        {!p.compact && (
          <button
            onClick={p.onReset}
            className="p-4 rounded-2xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition-all active:scale-95"
            title="Réinitialiser"
            aria-label="Réinitialiser"
          >
            <RotateCcw className="w-6 h-6" />
          </button>
        )}
        <button
          onClick={p.onToggle}
          disabled={inMeeting}
          className={`rounded-3xl transition-all active:scale-95 shadow-lg disabled:opacity-40 disabled:cursor-not-allowed ${
            p.compact ? 'p-4' : 'p-6'
          } ${p.running ? 'bg-zinc-100 text-zinc-950 hover:bg-zinc-50' : 'bg-emerald-500 text-black hover:bg-emerald-400'}`}
          title={withShortcut(p.running ? 'Pause' : 'Démarrer', p.shortcuts, 'toggle-timer')}
          aria-label={p.running ? 'Pause' : 'Démarrer'}
        >
          {p.running ? (
            <Pause className={`${p.compact ? 'w-6 h-6' : 'w-8 h-8'} fill-current`} />
          ) : (
            <Play className={`${p.compact ? 'w-6 h-6' : 'w-8 h-8'} fill-current`} />
          )}
        </button>
        <button
          onClick={p.onNext}
          disabled={!p.task}
          className={`rounded-2xl bg-zinc-800 hover:bg-zinc-700 text-emerald-500 transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
            p.compact ? 'p-3' : 'p-4'
          }`}
          title={withShortcut('Terminer la tâche et passer à la suivante', p.shortcuts, 'next-task')}
          aria-label="Terminer la tâche et passer à la suivante"
        >
          <CheckCheck className={p.compact ? 'w-5 h-5' : 'w-6 h-6'} />
        </button>
        <button
          onClick={p.onMeeting}
          className={`rounded-2xl transition-all active:scale-95 ${p.compact ? 'p-3' : 'p-4'} ${
            inMeeting && !inMessages ? 'bg-amber-500 text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
          }`}
          title={withShortcut(inMeeting && !inMessages ? 'Terminer la réunion' : 'Démarrer une réunion', p.shortcuts, 'toggle-meeting')}
          aria-label="Réunion"
        >
          <Users className={p.compact ? 'w-5 h-5' : 'w-6 h-6'} />
        </button>
        <button
          onClick={p.onMessages}
          className={`rounded-2xl transition-all active:scale-95 ${p.compact ? 'p-3' : 'p-4'} ${
            inMessages ? 'bg-pink-500 text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
          }`}
          title={withShortcut(inMessages ? 'Quitter la messagerie' : 'Lire mes mails et messages', p.shortcuts, 'toggle-messages')}
          aria-label="Messagerie"
        >
          <Mail className={p.compact ? 'w-5 h-5' : 'w-6 h-6'} />
        </button>
        <button
          onClick={p.onSkip}
          disabled={inMeeting}
          className={`rounded-2xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition-all active:scale-95 disabled:opacity-40 ${
            p.compact ? 'p-3' : 'p-4'
          }`}
          title={withShortcut('Passer à la phase suivante', p.shortcuts, 'skip-phase')}
          aria-label="Passer"
        >
          <SkipForward className={p.compact ? 'w-5 h-5' : 'w-6 h-6'} />
        </button>
      </div>

      {(goalVisible || generations) && (
        <div className={`flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-zinc-500 ${p.compact ? 'mt-3' : 'mt-6'}`}>
          {goalVisible && (
            <span className={`flex items-center gap-1.5 ${p.goal.done >= p.goal.target ? 'text-emerald-500' : ''}`} title="Objectif du jour">
              <Target className="w-3.5 h-3.5" />
              {p.goal.done}/{p.goal.target}
              {!generations && ' Pomodoros'}
            </span>
          )}
          {generations && (
            <span
              className={`flex items-center gap-1.5 whitespace-nowrap ${p.generations.blocked + p.generations.review > 0 ? 'text-violet-500' : ''}`}
              title="Générations IA"
            >
              <Bot className="w-3.5 h-3.5" />
              {generations}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
