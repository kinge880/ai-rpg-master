import React, { useState } from 'react';
import { Compass, Feather, House, KeyRound, MonitorPlay, Swords, UserRound } from 'lucide-react';
import { Link, useRouter } from '../lib/router';
import { JoinDialog } from './JoinDialog';

const NAV = [
  { to: '/', label: 'Início', icon: House },
  { to: '/explorar', label: 'Explorar', icon: Compass },
  { to: '/criar', label: 'Criar', icon: Feather },
  { to: '/mesas', label: 'Mesas', icon: Swords },
  { to: '/perfil', label: 'Perfil', icon: UserRound },
];

const isCurrent = (path: string, to: string) => (to === '/' ? path === '/' : path.startsWith(to));

export const Wordmark: React.FC = () => (
  <Link to="/" className="flex min-h-11 items-center gap-2.5 font-display text-2xl leading-none font-semibold text-slate-100">
    <svg viewBox="0 0 32 32" aria-hidden="true" className="size-7">
      <path d="M16 2 L28 9 V23 L16 30 L4 23 V9 Z" fill="#ffb84d" />
      <path d="M16 9 C20 13 21 16 21 18.500 A5 5 0 0 1 11 18.500 C11 16 12 13 16 9 Z" fill="#0a1618" />
    </svg>
    AI RPG Master
  </Link>
);

export const SiteLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { path } = useRouter();
  const [joining, setJoining] = useState(false);
  return (
    <div className="min-h-dvh pb-20 [--bottom-nav:calc(4rem+env(safe-area-inset-bottom))] md:pb-0 max-md:short:[--bottom-nav:0px]">
      <header className="sticky top-0 z-30 border-b border-line/60 bg-night/95 pt-(--safe-top) backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-4 sm:px-6">
          <Wordmark />
          <nav aria-label="Principal" className="hidden gap-1 md:flex">
            {NAV.map(({ to, label }) => (
              <Link
                key={to}
                to={to}
                aria-current={isCurrent(path, to) ? 'page' : undefined}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-300 hover:text-white aria-[current=page]:bg-raised aria-[current=page]:text-white"
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link to="/admin" className="btn btn-ghost hidden lg:inline-flex">
              <MonitorPlay className="size-4" /> Painel do anfitrião
            </Link>
            <button type="button" onClick={() => setJoining(true)} className="btn btn-quiet hidden whitespace-nowrap md:inline-flex">
              <KeyRound className="size-4" />
              Entrar com código
            </button>
          </div>
        </div>
      </header>

      <main>{children}</main>

      <nav aria-label="Principal" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-night pb-[env(safe-area-inset-bottom)] short:hidden md:hidden">
        {NAV.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            aria-current={isCurrent(path, to) ? 'page' : undefined}
            className="flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-slate-400 aria-[current=page]:text-lamp"
          >
            <Icon className="size-5" /> {label}
          </Link>
        ))}
      </nav>
      {joining && <JoinDialog onClose={() => setJoining(false)} />}
    </div>
  );
};
