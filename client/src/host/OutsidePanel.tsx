import React, { useState } from 'react';
import { Check, Copy, Globe } from 'lucide-react';
import { api, errorText } from '../lib/api';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';

interface Outside {
  state: 'desligado' | 'abrindo' | 'ligado';
  installed: boolean;
  inviteBase?: string;
  error?: string;
}

/** Link temporário para quem está em outra casa. Nasce desligado e morre quando o anfitrião desliga. */
export const OutsidePanel: React.FC<{ roomCode: string }> = ({ roomCode }) => {
  const saved = useRequest('outside', () => api<Outside>('/api/admin/outside'));
  const [changed, setChanged] = useState<Outside>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const now = changed ?? saved.data;
  if (!now) return null;
  const link = now.inviteBase && `${now.inviteBase}/play/${roomCode}`;

  const turn = async (on: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      setChanged(await api<Outside>('/api/admin/outside', { method: 'POST', body: { on } }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2 className="flex items-center gap-2 text-2xl"><Globe className="size-5 text-lamp" aria-hidden="true" /> Jogar de fora de casa</h2>
      {link ? (
        <>
          <p className="mt-2 text-sm text-slate-300">Mande este link para quem está longe. Quem tem o link entra na mesa, mas não abre o painel.</p>
          <p className="mt-3 rounded-lg bg-panel p-3 text-sm break-all select-all">{link}</p>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {
                setError('Este navegador não deixa copiar. Selecione o link acima.');
              }
            }}
            className="btn btn-primary mt-3 w-full"
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Link copiado' : 'Copiar link'}
          </button>
          <button type="button" disabled={busy} onClick={() => turn(false)} className="btn btn-quiet mt-2 w-full">Desligar e cancelar o link</button>
        </>
      ) : now.installed ? (
        <>
          <p className="mt-2 text-sm text-slate-300">Cria um link temporário, pela rede da Cloudflare. Ele para de valer quando você desliga ou fecha o servidor.</p>
          <button type="button" disabled={busy} onClick={() => turn(true)} className="btn btn-quiet mt-3 w-full">{busy ? 'Abrindo o link…' : 'Criar link'}</button>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm text-slate-300">Falta um programa gratuito no computador do servidor. Abra o arquivo <strong className="whitespace-nowrap">INSTALAR_ACESSO_EXTERNO.bat</strong>, na pasta do jogo, e depois confira aqui.</p>
          <button type="button" onClick={() => { setChanged(undefined); saved.reload(); }} className="btn btn-quiet mt-3 w-full">Já instalei</button>
        </>
      )}
      {(error ?? now.error) && now.installed && <div className="mt-3"><Notice tone="error">{error ?? now.error}</Notice></div>}
    </section>
  );
};
