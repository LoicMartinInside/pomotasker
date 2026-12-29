import type { SoundId } from '../types';

// Son généré localement (Web Audio) : plus de dépendance à une URL externe.
let audioCtx: AudioContext | null = null;

/** À appeler lors d'un geste utilisateur pour autoriser la lecture audio ensuite. */
export function unlockAudio(): void {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
  } catch {
    /* Web Audio indisponible */
  }
}

export const SOUNDS: { id: SoundId; label: string }[] = [
  { id: 'bip', label: 'Bip (3 notes)' },
  { id: 'carillon', label: 'Carillon' },
  { id: 'douce', label: 'Douce' },
  { id: 'cloche', label: 'Cloche' },
];

type Note = { freq: number; at: number; dur: number; type?: OscillatorType };

const PATTERNS: Record<SoundId, Note[]> = {
  bip: [0, 0.25, 0.5].map((at) => ({ freq: 880, at, dur: 0.18 })),
  carillon: [
    { freq: 659.25, at: 0, dur: 0.5 },
    { freq: 783.99, at: 0.22, dur: 0.5 },
    { freq: 1046.5, at: 0.44, dur: 0.9 },
  ],
  douce: [
    { freq: 523.25, at: 0, dur: 0.9, type: 'triangle' },
    { freq: 659.25, at: 0.35, dur: 1.1, type: 'triangle' },
  ],
  cloche: [
    { freq: 880, at: 0, dur: 1.6 },
    { freq: 1760, at: 0, dur: 0.8 },
    { freq: 2640, at: 0, dur: 0.4 },
  ],
};

/** Joue le son choisi (généré localement, aucun fichier externe). volume : 0–100. */
export function playSound(id: SoundId = 'bip', volume = 60): void {
  try {
    unlockAudio();
    if (!audioCtx || volume <= 0) return;
    const ctx = audioCtx;
    const peak = 0.5 * (Math.min(100, volume) / 100);
    for (const note of PATTERNS[id] ?? PATTERNS.bip) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type ?? 'sine';
      osc.frequency.value = note.freq;
      const t = ctx.currentTime + note.at;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + note.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + note.dur + 0.05);
    }
  } catch {
    /* ignore */
  }
}
