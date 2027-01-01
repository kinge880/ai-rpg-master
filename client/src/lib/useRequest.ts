import { useCallback, useEffect, useState } from 'react';
import { errorText } from './api';

/** Carrega dados ao montar e quando `key` muda. Respostas antigas são descartadas. */
export function useRequest<T>(key: string, load: () => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setState((prev) => ({ data: attempt ? prev.data : undefined, loading: true }));
    load().then(
      (data) => current && setState({ data, loading: false }),
      (err) => current && setState({ error: errorText(err), loading: false })
    );
    return () => {
      current = false;
    };
    // `load` é recriada a cada render; `key` é o que identifica o pedido.
  }, [key, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}
