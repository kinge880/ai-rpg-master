import { useState } from 'react';
import { storage } from '../lib/api';

const SIZES = ['1rem', '1.125rem', '1.3rem', '1.5rem'];

export function useReading() {
  const [size, setSizeState] = useState(() => {
    const saved = Number(storage.read('rpg_reading_size'));
    return storage.read('rpg_reading_size') !== '' && SIZES[saved] ? saved : 1;
  });
  const [page, setPageState] = useState<'noite' | 'papel'>(() => (storage.read('rpg_reading_page') === 'papel' ? 'papel' : 'noite'));
  return {
    size,
    page,
    fontSize: SIZES[size],
    canGrow: size < SIZES.length - 1,
    canShrink: size > 0,
    setSize: (next: number) => {
      storage.write('rpg_reading_size', String(next));
      setSizeState(next);
    },
    setPage: (next: 'noite' | 'papel') => {
      storage.write('rpg_reading_page', next);
      setPageState(next);
    },
  };
}
export type Reading = ReturnType<typeof useReading>;
