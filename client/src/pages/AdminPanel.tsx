import React, { useEffect, useState } from 'react';
import type { AdminXRayState, AIConfigPublic, CampaignPhase, CampaignStoryLink, CampaignSummaryInfo } from '@rpg/shared';
import { Check, Copy, Download, EyeOff, Library, MonitorPlay, Pause, Play, Plus, Settings, Sparkles, Trash2, Upload } from 'lucide-react';
import { useGameSocket } from '../hooks/useGameSocket';
import { AudioControl, AudioInvite } from '../components/AudioControl';
import { useSyncedScene } from '../hooks/useSyncedScene';
import { useTableSound } from '../hooks/useTableSound';
import { Backstage } from '../host/Backstage';
import { OutsidePanel } from '../host/OutsidePanel';
import { Companion } from '../play/Companion';
import { BookLink, EndStoryButton } from '../play/StoryEnd';
import { PartyPanel } from '../host/PartyPanel';
import { SettingsPanel } from '../host/SettingsPanel';
import { api, asHost, errorText, hostFetch } from '../lib/api';
import { Link, useRouter } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { isCompanion } from '@rpg/shared';
import { Chronicle } from '../play/Chronicle';
import { CoverArt, sceneForTheme } from '../story/CoverArt';
import { Wordmark } from '../story/SiteLayout';

type Section = 'mesa' | 'bastidores' | 'mesas' | 'config';
const SECTIONS: Array<{ id: Section; label: string; icon: typeof Play }> = [
  { id: 'mesas', label: 'Mesas', icon: Library },
  { id: 'mesa', label: 'Ao vivo', icon: MonitorPlay },
  { id: 'bastidores', label: 'Bastidores', icon: EyeOff },
  { id: 'config', label: 'Configurar', icon: Settings },
];
const PHASE: Record<CampaignPhase, string> = {
  session_zero: 'Sessão zero', char_creation: 'Criando personagens', active: 'Em jogo', paused: 'Pausada', finished: 'Terminada',
};

interface HostData {
  campaigns: CampaignSummaryInfo[];
  links: Record<string, CampaignStoryLink>;
  config: AIConfigPublic;
}

const loadHost = async (): Promise<HostData | undefined> =>
  asHost(async () => {
    const [campaigns, links, config] = await Promise.all([
      api<CampaignSummaryInfo[]>('/api/admin/campaigns'),
      api<Record<string, CampaignStoryLink>>('/api/admin/library/links'),
      api<AIConfigPublic>('/api/admin/config'),
    ]);
    return { campaigns, links, config };
  });

const downloadBackup = async (campaign: CampaignSummaryInfo) => {
  const res = await hostFetch(`/api/admin/campaigns/${campaign.id}/backup`);
  if (!res.ok) throw new Error('Não foi possível gerar o backup.');
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: `rpg-backup-${campaign.roomCode}.json` });
  a.click();
  URL.revokeObjectURL(url);
};

export const AdminPanel: React.FC = () => {
  const { query, navigate } = useRouter();
  const host = useRequest('host', loadHost);
  const [config, setConfig] = useState<AIConfigPublic>();
  const [banner, setBanner] = useState<{ tone: 'info' | 'error'; text: string }>();
  const [manual, setManual] = useState('');
  const [copied, setCopied] = useState(false);

  const campaigns = host.data?.campaigns ?? [];
  const selectedId = query.get('mesa') ?? '';
  const selected = campaigns.find((c) => c.id === selectedId);
  const section = (SECTIONS.find((s) => s.id === query.get('aba'))?.id ?? (selectedId ? 'mesa' : 'mesas')) as Section;
  const aiConfig = config ?? host.data?.config;

  const game = useGameSocket({ campaignId: selected?.id, admin: true });
  const { state, preparing } = useSyncedScene(game.state);
  useTableSound(state, false, game.state?.comfortPause);
  const latest = [...(state?.events ?? [])].reverse().find((e) => e.type === 'narration' || e.type === 'npc_dialogue');

  const qr = useRequest(`qr:${selected?.id ?? ''}`, async () =>
    selected ? api<{ joinUrl: string; roomCode: string; qrDataUrl: string }>(`/api/admin/campaigns/${selected.id}/qrcode`) : undefined
  );
  const xray = useRequest(`xray:${section === 'bastidores' ? selected?.id : ''}`, async () =>
    section === 'bastidores' && selected ? api<AdminXRayState>(`/api/admin/campaigns/${selected.id}/xray`) : undefined
  );

  const pin = useRequest(`pin:${section === 'config'}`, async () => (section === 'config' ? api<{ pin?: string }>('/api/admin/auth/pin') : undefined));

  const lastEventId = state?.events[state.events.length - 1]?.id;
  useEffect(() => {
    if (section === 'bastidores' && xray.data) xray.reload();
  }, [lastEventId]);

  const say = (text: string, type: 'ok' | 'err' = 'ok') => setBanner({ text, tone: type === 'err' ? 'error' : 'info' });
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(undefined), 6000);
    return () => clearTimeout(t);
  }, [banner]);

  const go = (next: Section, campaignId = selectedId) => {
    const params = new URLSearchParams();
    if (campaignId) params.set('mesa', campaignId);
    params.set('aba', next);
    navigate(`/admin?${params}`);
  };
  const attempt = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (err) {
      say(errorText(err), 'err');
    }
  };
  const openBackup = async (file: File) => {
    let body: unknown;
    try {
      body = JSON.parse(await file.text());
    } catch {
      throw new Error('Este arquivo não é um backup de mesa.');
    }
    const restored = await api<CampaignSummaryInfo>('/api/admin/campaigns/restore', { method: 'POST', body });
    say(`Mesa "${restored.title}" aberta na sala ${restored.roomCode}.`);
    host.reload();
  };
  const setPhase = (phase: CampaignPhase) =>
    attempt(async () => {
      await api(`/api/admin/campaigns/${selectedId}/phase`, { method: 'POST', body: { phase } });
      host.reload();
    });
  const toggleSuggestions = () =>
    attempt(async () =>
      setConfig(await api<AIConfigPublic>('/api/admin/config', { method: 'PUT', body: { showSuggestedActions: aiConfig?.showSuggestedActions === false } }))
    );
  const toggleLiveText = () => attempt(async () => setConfig(await api<AIConfigPublic>('/api/admin/config', { method: 'PUT', body: { liveText: aiConfig?.liveText === false } })));
  const coverOf = (c: CampaignSummaryInfo) => ({
    scene: host.data?.links[c.id]?.coverScene ?? sceneForTheme(c.theme),
    imageUrl: c.sceneImageUrl ?? host.data?.links[c.id]?.coverImageUrl,
  });

  const phase = state?.campaign.phase ?? selected?.phase;
  const ready = state?.players.filter((p) => p.ready).length ?? 0;
  const turn = state?.combat?.active ? state.combat.initiativeOrder[state.combat.currentTurnIndex] : undefined;
  const needsTable = (section === 'mesa' || section === 'bastidores') && !selected;

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      <aside className="border-b border-line bg-panel lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r lg:border-b-0">
        <div className="px-4 pt-[calc(0.5rem+var(--safe-top))] pb-1 lg:p-5"><Wordmark /></div>
        <nav aria-label="Painel do anfitrião" className="grid grid-cols-4 gap-1 px-2 pb-2 lg:flex lg:flex-col lg:px-3 lg:pb-3">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? 'page' : undefined}
              onClick={() => go(id)}
              className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium text-slate-300 max-lg:min-h-14 max-lg:flex-col max-lg:justify-center max-lg:gap-1 max-lg:px-1 max-lg:text-xs hover:bg-raised hover:text-white aria-[current=page]:bg-raised aria-[current=page]:text-lamp"
            >
              <Icon className="size-4 max-lg:size-5" /> {label}
            </button>
          ))}
        </nav>
        {aiConfig && (
          <button type="button" onClick={() => go('config')} className="mt-auto hidden p-5 text-left text-sm text-slate-400 hover:text-slate-100 lg:block">
            <span className="block font-semibold text-slate-200">{aiConfig.defaultProvider === 'mock' ? 'Modo de teste, sem IA' : `IA: ${aiConfig.defaultProvider}`}</span>
            <span className="block truncate">{aiConfig.masterModel}</span>
          </button>
        )}
      </aside>

      <main className="min-w-0 px-4 py-6 sm:px-8 lg:py-8">
        <div aria-live="polite">{banner && <div className="mb-5"><Notice tone={banner.tone}>{banner.text}</Notice></div>}</div>
        {host.error && <Notice tone="error">{host.error} <button type="button" onClick={host.reload} className="ml-2 font-semibold underline">Tentar de novo</button></Notice>}
        {!host.loading && !host.error && !host.data && (
          <div className="max-w-lg">
            <h1 className="text-4xl">Este painel é do anfitrião</h1>
            <p className="mt-2 text-slate-300">Confirme o PIN para conduzir mesas por este aparelho.</p>
            <button type="button" onClick={host.reload} className="btn btn-primary mt-5">Informar PIN</button>
          </div>
        )}

        {host.data && section === 'mesas' && (
          <>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h1 className="text-5xl">Suas mesas</h1>
              <div className="flex flex-wrap gap-2">
                <label className="btn btn-quiet cursor-pointer focus-within:outline-2 focus-within:outline-lamp">
                  <Upload className="size-4" /> Abrir backup
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void attempt(() => openBackup(file));
                    }}
                  />
                </label>
                <Link to="/explorar" className="btn btn-primary"><Plus className="size-4" /> Nova mesa</Link>
              </div>
            </div>
            {aiConfig?.defaultProvider === 'mock' && (
              <div className="mt-5"><Notice>O Mestre está em modo de teste e repete respostas prontas. <button type="button" onClick={() => go('config')} className="-my-3 py-3 font-semibold text-lamp underline">Configurar uma IA</button></Notice></div>
            )}
            <ul className="mt-8 grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
              {campaigns.map((c) => (
                <li key={c.id} className="overflow-hidden rounded-xl bg-panel">
                  <button type="button" onClick={() => go('mesa', c.id)} className="block w-full text-left">
                    <CoverArt {...coverOf(c)} className="h-40 w-full" />
                    <span className="block p-4 pb-2">
                      <span className="block font-display text-2xl leading-tight font-semibold">{c.title}</span>
                      <span className="mt-1 block text-sm text-slate-400">{PHASE[c.phase]}, {c.playMode === 'story' ? 'modo história' : 'modo RPG'}, sala {c.roomCode}</span>
                    </span>
                  </button>
                  <div className="flex gap-1 px-2 pb-3">
                    <button type="button" onClick={() => go('mesa', c.id)} className="btn btn-ghost text-lamp">Conduzir</button>
                    <button type="button" onClick={() => attempt(() => downloadBackup(c))} className="btn btn-ghost"><Download className="size-4" /> Backup</button>
                    <button
                      type="button"
                      aria-label={`Excluir ${c.title}`}
                      onClick={() => {
                        if (!window.confirm(`Excluir a mesa "${c.title}" (sala ${c.roomCode})? Personagens e história dela são apagados e não há como desfazer.`)) return;
                        void attempt(async () => {
                          await api(`/api/admin/campaigns/${c.id}`, { method: 'DELETE' });
                          say(`Mesa "${c.title}" excluída.`);
                          host.reload();
                        });
                      }}
                      className="btn btn-ghost ml-auto hover:text-ember"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {campaigns.length === 0 && <p className="mt-8 text-slate-300">Nenhuma mesa aberta. Escolha uma história para começar a primeira.</p>}
          </>
        )}

        {host.data && needsTable && (
          <div>
            <h1 className="text-4xl">Qual mesa?</h1>
            <ul className="mt-5 max-w-xl divide-y divide-line border-y border-line">
              {campaigns.map((c) => <li key={c.id}><button type="button" onClick={() => go(section, c.id)} className="flex min-h-14 w-full items-center justify-between gap-4 text-left hover:text-lamp"><span className="font-semibold">{c.title}</span><span className="text-sm text-slate-400">{c.roomCode}</span></button></li>)}
            </ul>
          </div>
        )}

        {section === 'mesa' && selected && (
          <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-4xl leading-none">{selected.title}</h1>
                  <p className="mt-1.5 text-sm text-slate-400">{phase && PHASE[phase]}, {state?.campaign.playMode === 'story' ? 'modo história' : 'modo RPG'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {phase === 'active' ? (
                    <>
                      <button type="button" onClick={() => setPhase('paused')} className="btn btn-quiet"><Pause className="size-4" /> Pausar</button>
                      <button type="button" disabled={game.gmTyping} onClick={() => game.triggerGM('Avance a cena com iniciativa narrativa, criando um acontecimento ou gancho.')} className="btn btn-primary"><Sparkles className="size-4" /> Fazer a história andar</button>
                    </>
                  ) : phase === 'finished' ? (
                    <button type="button" onClick={() => setPhase('active')} className="btn btn-quiet"><Play className="size-4 fill-current" /> Continuar esta história</button>
                  ) : (
                    <button type="button" disabled={!state || state.characters.length === 0} onClick={() => setPhase('active')} className="btn btn-primary text-base">
                      <Play className="size-4 fill-current" /> {phase === 'paused' ? 'Retomar' : `Começar a história${state ? ` (${ready}/${state.players.length} prontos)` : ''}`}
                    </button>
                  )}
                </div>
              </div>

              <div className="reading mt-5 flex h-[min(42rem,70dvh)] flex-col overflow-hidden rounded-xl bg-panel">
                <Chronicle key={selected.id} events={state?.events ?? []} sceneTitle={state?.campaign.currentScene ?? ''} sceneImageUrl={state?.campaign.sceneImageUrl} cover={coverOf(selected).scene} gmTyping={game.gmTyping || preparing} draft={game.draft} onUndo={state?.canRevert ? game.undoTurn : undefined} onRetry={state?.canRevert ? game.retryTurn : undefined} />
              </div>

              {(turn || (state?.explorationRound && state.explorationRound.totalOnlinePlayers > 1)) && (
                <div className="mt-3 flex items-center justify-between gap-4 rounded-lg bg-panel px-4 py-2 text-sm">
                  {turn ? (
                    <><span>Combate, rodada {state?.combat?.round}. Vez de <strong>{turn.name}</strong></span><button type="button" onClick={game.advanceCombatTurn} className="btn btn-quiet">Avançar turno</button></>
                  ) : (
                    <><span>{state?.explorationRound?.actedPlayerIds.length} de {state?.explorationRound?.totalOnlinePlayers} já agiram</span>{Boolean(state?.explorationRound?.actedPlayerIds.length) && <button type="button" onClick={game.resolveRound} className="btn btn-quiet">Continuar sem esperar</button>}</>
                  )}
                </div>
              )}
              <div className="-mx-4"><AudioInvite narration={latest} campaignId={selected.id} /></div>
              {game.state?.comfortPause && <div className="mt-3"><Notice>A mesa está em pausa a pedido de alguém. <button type="button" onClick={() => game.comfortResume({ change: true })} className="-my-3 py-3 font-semibold text-lamp underline">Mudar de assunto</button></Notice></div>}
              {game.errorMsg && <div className="mt-3"><Notice tone="error">{game.errorMsg}</Notice></div>}

              <form
                className="mt-4 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!manual.trim()) return;
                  game.sendManualNarration(manual);
                  setManual('');
                }}
              >
                <input aria-label="Narrar você mesmo" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Narre você mesmo" className="field" />
                <button type="submit" disabled={!manual.trim()} className="btn btn-quiet">Narrar</button>
              </form>
              <div className="mt-4 flex flex-wrap gap-2">
                <AudioControl className="btn btn-quiet" />
                <button type="button" aria-pressed={aiConfig?.showSuggestedActions !== false} onClick={toggleSuggestions} className="btn btn-quiet">Ações sugeridas: {aiConfig?.showSuggestedActions === false ? 'desligadas' : 'ligadas'}</button>
                <button type="button" aria-pressed={aiConfig?.liveText !== false} onClick={toggleLiveText} title="Desligado, o texto só aparece depois de conferido com a ficha" className="btn btn-quiet">Texto ao vivo: {aiConfig?.liveText === false ? 'desligado' : 'ligado'}</button>
              </div>
            </div>

            <div className="space-y-8">
              {qr.data && (
                <section className="rounded-xl bg-page p-5 text-center text-ink">
                  <img src={qr.data.qrDataUrl} alt={`QR Code para entrar na sala ${qr.data.roomCode}`} className="mx-auto w-44 mix-blend-multiply" />
                  <p className="mt-3 font-display text-4xl leading-none font-semibold tracking-[0.2em]">{qr.data.roomCode}</p>
                  <p className="mt-2 text-sm break-all">{qr.data.joinUrl}</p>
                  <button
                    type="button"
                    onClick={() => attempt(async () => {
                      if (!navigator.clipboard) throw new Error('Este navegador não deixa copiar. Selecione o endereço acima.');
                      await navigator.clipboard.writeText(qr.data!.joinUrl);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    })}
                    className="btn mt-3 w-full bg-ink text-page hover:bg-slate-800"
                  >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Endereço copiado' : 'Copiar endereço'}
                  </button>
                  <a href={`/play/${qr.data.roomCode}`} target="_blank" rel="noreferrer" className="btn mt-1 w-full hover:underline">Jogar neste computador</a>
                  <a href={`/tv/${qr.data.roomCode}`} target="_blank" rel="noreferrer" className="btn w-full hover:underline">Abrir a tela da TV</a>
                </section>
              )}
              {state && <PartyPanel state={state} />}
              {state && phase !== 'finished' && (
                <section>
                  <h2 className="text-2xl">Companheiro de IA</h2>
                  {state.characters.filter((c) => isCompanion(c.playerId)).map((c) => <p key={c.id} className="mt-1 text-sm text-slate-300">{c.name}, {c.archetype}, vida {c.hpCurrent}/{c.hpMax}</p>)}
                  <div className="mt-3"><Companion state={state} onAdd={game.addCompanion} onRemove={game.removeCompanion} /></div>
                </section>
              )}
              <OutsidePanel roomCode={selected.roomCode} />
              <section className="space-y-2">
                <h2 className="text-2xl">Guardar a história</h2>
                <BookLink roomCode={selected.roomCode} />
                {phase === 'active' && <EndStoryButton group={false} disabled={game.gmTyping || Boolean(turn)} onEnd={game.endStory} />}
              </section>
            </div>
          </div>
        )}

        {section === 'bastidores' && selected && (
          <>
            <p className="mb-6 text-slate-400">{selected.title}. Não mostre esta tela aos jogadores.</p>
            {xray.data && <Backstage xray={xray.data} />}
            {xray.error && <Notice tone="error">{xray.error}</Notice>}
          </>
        )}

        {host.data && section === 'config' && (
          <>
            <h1 className="mb-6 text-5xl">Configurações</h1>
            {pin.data?.pin && <p className="mb-6 text-slate-300">Para abrir este painel em outro aparelho da casa, use o PIN <strong className="font-display text-xl tracking-widest text-lamp select-all">{pin.data.pin}</strong>. Ele só aparece neste computador.</p>}
            <SettingsPanel onSaved={setConfig} showBanner={say} />
          </>
        )}
      </main>
    </div>
  );
};
