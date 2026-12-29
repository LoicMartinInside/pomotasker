import { useCallback, useEffect, useRef, useState } from 'react';
import { native } from '../native';
import { Action, migrateState } from '../state';
import { AppState } from '../types';

const SAVE_DELAY_MS = 800;
const RETRY_MS = 15_000;

export type PersistStatus = 'loading' | 'ready' | 'load-error';

/**
 * Charge data.json puis l'enregistre à chaque modification.
 * Aucun enregistrement tant que le chargement n'a pas réussi (pas d'écrasement par un état vide).
 */
export function usePersistence(state: AppState, dispatch: (a: Action) => void) {
  const [status, setStatus] = useState<PersistStatus>('loading');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const latest = useRef(state);
  const saved = useRef<AppState | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  latest.current = state;

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const json = await native.loadState();
      dispatch({ type: 'LOAD', state: migrateState(json === null ? null : JSON.parse(json)) });
      setStatus('ready');
    } catch (e) {
      console.error('Chargement impossible', e);
      setStatus('load-error');
    }
  }, [dispatch]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Enregistre l'état courant. Les écritures se suivent : une ancienne n'écrase jamais une plus récente. */
  const save = useCallback((): Promise<void> => {
    const run = async () => {
      const snapshot = latest.current;
      if (saved.current === snapshot) return;
      try {
        await native.saveState(JSON.stringify({ ...snapshot, savedAt: Date.now() }, null, 2));
        saved.current = snapshot;
        setSaveError(null);
      } catch (e) {
        console.error('Enregistrement impossible', e);
        setSaveError(`Vos dernières modifications ne sont pas enregistrées (${String(e)}). Nouvel essai automatique.`);
        throw e;
      }
    };
    const result = queue.current.then(run);
    queue.current = result.catch(() => {});
    return result;
  }, []);

  useEffect(() => {
    if (status !== 'ready') return;
    const timeout = setTimeout(() => void save().catch(() => {}), SAVE_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [state, status, retryTick, save]);

  useEffect(() => {
    if (!saveError) return;
    const id = setInterval(() => setRetryTick((t) => t + 1), RETRY_MS);
    return () => clearInterval(id);
  }, [saveError]);

  /** Enregistrement immédiat avant de quitter ; sans effet si rien n'a été chargé. */
  const flush = useCallback(() => (status === 'ready' ? save() : Promise.resolve()), [status, save]);

  return { status, saveError, retryLoad: load, flush };
}
