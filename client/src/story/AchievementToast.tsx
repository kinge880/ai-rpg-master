import React, { useEffect, useState } from 'react';
import { Award } from 'lucide-react';
import { ACHIEVEMENT_EVENT, ACHIEVEMENTS } from '../lib/profile';

/** Aviso curto que entra em fila e sai sozinho. Não cobre a caixa de texto nem pede toque. */
export const AchievementToast: React.FC = () => {
  const [queue, setQueue] = useState<string[]>([]);
  useEffect(() => {
    const add = (e: Event) => setQueue((q) => [...q, (e as CustomEvent<string>).detail]);
    window.addEventListener(ACHIEVEMENT_EVENT, add);
    return () => window.removeEventListener(ACHIEVEMENT_EVENT, add);
  }, []);
  useEffect(() => {
    if (queue.length === 0) return;
    const next = setTimeout(() => setQueue((q) => q.slice(1)), 3200);
    return () => clearTimeout(next);
  }, [queue]);
  const current = ACHIEVEMENTS.find((a) => a.id === queue[0]);
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-[calc(4.5rem+var(--safe-top))] z-50 flex justify-center px-4">
      {current && (
        <p className="flex items-center gap-3 rounded-full border border-lamp bg-night py-2 pr-5 pl-3">
          <Award className="size-6 text-lamp" aria-hidden="true" />
          <span className="text-sm">Conquista: <strong className="font-display text-lg leading-none font-semibold">{current.title}</strong></span>
        </p>
      )}
    </div>
  );
};
