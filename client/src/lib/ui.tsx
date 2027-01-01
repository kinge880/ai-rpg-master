import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { api, errorText, HOST_PIN_EVENT, setHostPin } from './api';
import { Link } from './router';

export const Dialog: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      aria-label={title}
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-2xl border border-line bg-panel p-0 text-slate-100 backdrop:bg-night/80"
    >
      <div className="p-6">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-2xl leading-tight">{title}</h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label="Fechar" className="-mt-2 -mr-2 grid size-11 place-items-center rounded-lg text-slate-400 hover:bg-raised hover:text-white">
            <X className="size-5" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
};

/** Opção grande de tocar, usada quando a escolha precisa de explicação. */
export const Choice: React.FC<{ name: string; checked: boolean; onSelect: () => void; icon: React.ReactNode; title: string; text: string }> = ({
  name, checked, onSelect, icon, title, text,
}) => (
  <label className="flex cursor-pointer gap-3 rounded-xl border border-line p-4 has-checked:border-lamp has-checked:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-lamp">
    <input type="radio" name={name} checked={checked} onChange={onSelect} className="sr-only" />
    <span className={checked ? 'text-lamp' : 'text-slate-400'}>{icon}</span>
    <span>
      <span className="block font-semibold">{title}</span>
      <span className="mt-0.5 block text-sm text-slate-300">{text}</span>
    </span>
  </label>
);

export const Notice: React.FC<{ tone?: 'error' | 'info'; children: React.ReactNode }> = ({ tone = 'info', children }) => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    className={`rounded-lg border px-4 py-3 text-sm ${tone === 'error' ? 'border-ember/50 bg-ember/10 text-slate-100' : 'border-line bg-panel text-slate-200'}`}
  >
    {children}
  </div>
);

export const NotFound: React.FC<{ title: string; text: string }> = ({ title, text }) => (
  <div className="mx-auto max-w-xl px-4 py-16 sm:px-6 sm:py-24">
    <h1 className="text-4xl sm:text-5xl">{title}</h1>
    <p className="mt-3 text-lg text-slate-300">{text}</p>
    <div className="mt-6 flex flex-wrap gap-3">
      <Link to="/explorar" className="btn btn-primary">Ver as histórias</Link>
      <Link to="/" className="btn btn-quiet">Ir para o início</Link>
    </div>
  </div>
);

/** Sem isto, uma falha em qualquer parte da tela deixa a página em branco no meio da partida. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto max-w-xl px-4 py-16 sm:px-6 sm:py-24">
        <h1 className="text-4xl sm:text-5xl">Esta tela parou de funcionar</h1>
        <p className="mt-3 text-lg text-slate-300">A história está guardada no servidor. Recarregue para continuar de onde parou.</p>
        <button type="button" onClick={() => window.location.reload()} className="btn btn-primary mt-6">Recarregar</button>
      </div>
    );
  }
}

/** Trilho de cartões. No dedo desliza; no mouse, que não arrasta, ganha setas enquanto houver o que mostrar. */
export const Rail: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setRoom({ left: el.scrollLeft > 8, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 8 });
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [React.Children.count(children)]);
  const arrow = (side: 'left' | 'right') => (
    <button
      type="button"
      aria-label={side === 'left' ? `${label}: voltar` : `${label}: ver mais`}
      onClick={() => ref.current?.scrollBy({ left: (side === 'left' ? -0.8 : 0.8) * ref.current.clientWidth, behavior: 'smooth' })}
      className={`absolute top-28 z-10 hidden size-12 place-items-center rounded-full border border-line bg-night text-slate-100 hover:bg-raised pointer-fine:grid ${side === 'left' ? '-left-4' : '-right-4'}`}
    >
      {side === 'left' ? <ChevronLeft className="size-6" /> : <ChevronRight className="size-6" />}
    </button>
  );
  return (
    <div className="relative">
      <div ref={ref} className="rail rail-bleed">{children}</div>
      {room.left && arrow('left')}
      {room.right && arrow('right')}
    </div>
  );
};

/** Confirma que quem está usando é o anfitrião, quando o acesso não vem do próprio PC do servidor. */
export const HostPinPrompt: React.FC = () => {
  const [resolve, setResolve] = useState<((ok: boolean) => void) | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const open = (e: Event) => {
      const done = (e as CustomEvent<(ok: boolean) => void>).detail;
      setPin('');
      setError(undefined);
      setResolve(() => done);
    };
    window.addEventListener(HOST_PIN_EVENT, open);
    return () => window.removeEventListener(HOST_PIN_EVENT, open);
  }, []);

  if (!resolve) return null;
  const finish = (ok: boolean) => {
    resolve(ok);
    setResolve(null);
  };
  return (
    <Dialog title="Você é o anfitrião?" onClose={() => finish(false)}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api('/api/admin/auth/verify', { method: 'POST', body: { pin } });
            setHostPin(pin.trim());
            finish(true);
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
        className="space-y-4"
      >
        <p className="text-sm text-slate-300">
          Abrir mesas e criar histórias usa a IA do computador do anfitrião, por isso pede o PIN dele. Se você só vai jogar, entre com o código da sala.
        </p>
        <div>
          <label htmlFor="host-pin" className="field-label">PIN do anfitrião</label>
          <input id="host-pin" type="password" autoComplete="current-password" autoFocus required value={pin} onChange={(e) => setPin(e.target.value)} className="field" />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <button type="submit" disabled={busy} className="btn btn-primary w-full">{busy ? 'Conferindo…' : 'Confirmar PIN'}</button>
      </form>
    </Dialog>
  );
};
