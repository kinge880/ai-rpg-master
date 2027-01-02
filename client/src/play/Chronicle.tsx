import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CoverScene, DiceRollResult, GameEvent, RollDegree, SceneDraft } from '@rpg/shared';
import { BookOpen, Coins, Dices, EyeOff, Feather, Flag, Heart, Package, Pause, Play, RefreshCw, Sparkles, Star, Swords, Trophy, Undo2, Volume2 } from 'lucide-react';
import { isImageLoaded } from '../lib/images';
import { CoverArt } from '../story/CoverArt';

export const DEGREE: Record<RollDegree, { label: string; className: string }> = {
  critical_success: { label: 'Sucesso crítico', className: 'text-lamp' },
  success: { label: 'Sucesso', className: 'text-emerald-400' },
  partial_success: { label: 'Sucesso com custo', className: 'text-sky-300' },
  failure: { label: 'Falha com complicação', className: 'text-ember' },
};

const changeIcon = (content: string) => {
  if (/combate|ataque|iniciativa/i.test(content)) return Swords;
  if (/ouro|\bPO\b|moeda|compr|vend/i.test(content)) return Coins;
  if (/\bHP\b|\bPV\b|sangr|ferid|condi|morr|cura/i.test(content)) return Heart;
  if (/item|invent|recebeu|\+\d* ?x /i.test(content)) return Package;
  if (/\bXP\b|n[ií]vel/i.test(content)) return Star;
  return Sparkles;
};

/** Falas em destaque, para achar de relance quem disse o quê no meio da narração. */
const withSpeech = (text: string): React.ReactNode[] =>
  // A IA às vezes devolve marcas de Markdown, que aqui apareceriam como asteriscos soltos.
  text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,4} /gm, '').split(/("[^"\n]+"|“[^”\n]+”)/).map((part, i) => (i % 2 ? <span key={i} style={{ color: 'var(--story-speech)' }}>{part}</span> : part));

const CARDS: Record<string, { label: string; icon: typeof Flag }> = {
  recap: { label: 'Anteriormente', icon: BookOpen },
  quest_active: { label: 'Nova missão', icon: Flag },
  chapter_done: { label: 'Fim de capítulo', icon: Trophy },
  quest_done: { label: 'Missão concluída', icon: Trophy },
  quest_failed: { label: 'Missão perdida', icon: Flag },
  fight: { label: 'Fim da luta', icon: Swords },
  level_up: { label: 'Subiu de nível', icon: Star },
  ending: { label: 'O destino de cada um', icon: Feather },
};

/** Momentos que merecem parar a leitura: missão aberta, missão cumprida e nível novo. */
const MomentCard: React.FC<{ event: GameEvent; action?: React.ReactNode }> = ({ event, action }) => {
  const meta = event.metadata as { card: string; detail?: string; reward?: string };
  const { label, icon: Icon } = CARDS[meta.card];
  if (meta.card === 'recap') {
    return (
      <section aria-label={label} className="rounded-xl border border-lamp/60 bg-night p-5 text-slate-100">
        <h3 className="flex items-center gap-2.5 font-display text-xl font-semibold text-lamp"><Icon className="size-5" aria-hidden="true" /> {label}</h3>
        <p className="story-text mt-2">{event.content}</p>
      </section>
    );
  }
  if (meta.card === 'ending') {
    const fates = (meta.detail ?? '').split('\n').filter(Boolean).map((line) => line.split(/: (.*)/));
    return (
      <section aria-label={label} className="rounded-xl border border-lamp/60 bg-night p-5 text-slate-100">
        <h3 className="flex items-center gap-2.5 font-display text-2xl font-semibold text-lamp"><Icon className="size-5" aria-hidden="true" /> {label}</h3>
        <dl className="mt-3 space-y-4">
          {fates.map(([who, fate]) => <div key={who}><dt className="font-display text-xl font-semibold break-words">{who}</dt><dd className="story-text mt-1">{fate}</dd></div>)}
        </dl>
      </section>
    );
  }
  if (meta.card === 'fight') {
    const rows = (meta.detail ?? '').split('\n').filter(Boolean).map((line) => line.split(/: (.*)/));
    return (
      <section aria-label={label} className="rounded-xl border border-ember/60 bg-night p-4 text-slate-100">
        <p className="flex items-center gap-2 text-sm text-slate-400"><Icon className="size-4 text-ember" aria-hidden="true" /> {label}</p>
        <h3 className="mt-1 font-display text-xl leading-tight font-semibold">{event.content}</h3>
        <dl className="mt-3 space-y-1.5 text-sm">
          {rows.map(([who, did]) => <div key={who} className="flex gap-3"><dt className="w-24 shrink-0 font-semibold break-words">{who}</dt><dd className="min-w-0 text-slate-300">{did}</dd></div>)}
        </dl>
        {meta.reward && (
          <div className="mt-3 border-t border-line pt-3 text-sm font-semibold text-lamp-soft">
            {meta.reward.split('\n').map((line, i) => <p key={i} className="flex items-center gap-2"><Coins className="size-4 shrink-0" aria-hidden="true" /> {line}</p>)}
          </div>
        )}
      </section>
    );
  }
  const levelUp = meta.card === 'level_up';
  const title = levelUp ? meta.detail : event.content.replace(/^[^:]+: /, '');
  return (
    <div className={`flex gap-4 rounded-xl border bg-night p-4 text-slate-100 ${meta.card === 'quest_failed' ? 'border-line' : 'border-lamp/60'}`}>
      <Icon className={`mt-1 size-6 shrink-0 ${meta.card === 'quest_failed' ? 'text-slate-400' : 'text-lamp'}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-slate-400">{label}</p>
        <p className="font-display text-xl leading-tight font-semibold">{title}</p>
        {!levelUp && meta.detail && <p className="mt-1 text-sm text-slate-300">{meta.detail}</p>}
        {levelUp && <p className="mt-1 text-sm text-slate-300">{event.content}</p>}
        {meta.reward && meta.card !== 'quest_failed' && <p className="mt-1.5 text-sm font-semibold text-lamp-soft">{meta.card === 'quest_done' || meta.card === 'chapter_done' ? 'Ganhou' : 'Recompensa'}: {meta.reward}</p>}
        {action}
      </div>
    </div>
  );
};

/** Ilustração da cena. A imagem anterior (ou o desenho da história) fica embaixo até a nova carregar. */
const SceneImage: React.FC<{ title: string; imageUrl?: string; cover: CoverScene }> = ({ title, imageUrl, cover }) => {
  const [ready, setReady] = useState(() => (isImageLoaded(imageUrl) ? imageUrl : undefined));
  return (
    <figure className="mb-5">
      <div className="relative aspect-[16/10] overflow-hidden rounded-xl bg-raised sm:aspect-[2/1]">
        <CoverArt scene={cover} className="absolute inset-0 size-full" />
        {ready && ready !== imageUrl && <img src={ready} alt="" className="absolute inset-0 size-full object-cover" />}
        {imageUrl && (
          <img
            key={imageUrl}
            src={imageUrl}
            alt={`Ilustração da cena: ${title}`}
            onLoad={() => setReady(imageUrl)}
            className={`absolute inset-0 size-full object-cover transition-opacity duration-700 ${ready === imageUrl ? 'opacity-100' : 'opacity-0'}`}
          />
        )}
      </div>
      <figcaption className="mt-3 font-display text-2xl font-semibold" style={{ color: 'var(--story-accent)' }}>{title}</figcaption>
    </figure>
  );
};

const DRAFT_ID = 'rascunho';

/** Texto do rascunho, se ele ainda continua a cena que está na tela. */
export function draftFor(draft: SceneDraft | null | undefined, events: GameEvent[]): string | undefined {
  if (!draft?.text) return undefined;
  const last = [...events].reverse().find((e) => e.type === 'narration');
  return last?.id === draft.after ? draft.text : undefined;
}

/** O rascunho e o texto final da mesma cena têm a mesma chave, e a tela não os troca por outro bloco. */
function sceneKeys(events: GameEvent[]): Map<string, string> {
  const keys = new Map<string, string>();
  let before = 'inicio';
  for (const e of events) {
    if (e.type !== 'narration' && e.type !== 'npc_dialogue') continue;
    keys.set(e.id, `depois-${before}`);
    before = e.id;
  }
  return keys;
}

interface ChronicleProps {
  events: GameEvent[];
  sceneTitle: string;
  sceneImageUrl?: string;
  cover: CoverScene;
  gmTyping?: boolean;
  /** A cena que ainda está sendo escrita. */
  draft?: SceneDraft | null;
  speakingId?: string | null;
  paused?: boolean;
  onListen?: (event: GameEvent) => void;
  /** Só quando a última rodada ainda pode voltar atrás. */
  onUndo?: () => void;
  onRetry?: () => void;
  /** Aparece no cartão de nível do próprio personagem. */
  levelAction?: (event: GameEvent) => React.ReactNode;
  /** A última cena não veio: o aviso fica no fim e precisa aparecer. */
  failed?: boolean;
  /** Escolhas da cena, logo depois do texto. */
  children?: React.ReactNode;
}

const TOLD = 'Conto: ';

interface Outcome { who: string; result: string; price?: string }
const RESULT: Record<string, string> = { consegue: 'conseguiu', consegue_com_preco: 'conseguiu, mas pagou um preço', nao_consegue: 'não conseguiu' };

/** Modo história: no que deu cada tentativa, no lugar do dado. */
const Outcomes: React.FC<{ list?: Outcome[] }> = ({ list }) =>
  list?.length ? (
    <ul className="mt-3 space-y-1 border-l-2 pl-3 text-sm" style={{ borderColor: 'var(--story-accent)', color: 'var(--story-muted)' }}>
      {list.map((o) => (
        <li key={o.who}>
          <strong>{o.who}</strong> {RESULT[o.result]}{o.price ? `: ${o.price}` : '.'}
        </li>
      ))}
    </ul>
  ) : null;

export const Chronicle: React.FC<ChronicleProps> = ({ events, sceneTitle, sceneImageUrl, cover, gmTyping, draft, speakingId, paused, onListen, onUndo, onRetry, levelAction, failed, children }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const latestRef = useRef<HTMLDivElement>(null);
  const firstPaint = useRef(true);
  const touch = () => void (handled.current = true);
  const readDraft = useRef(false);
  /** O leitor mexeu na tela desde que o rascunho apareceu. */
  const handled = useRef(false);
  const told = useMemo(() => events.filter((e) => e.type !== 'journal'), [events]);
  const writing = draftFor(draft, told);
  // O rascunho entra como a última narração: quando o texto final chega, ocupa o mesmo lugar, sem pular.
  const visible = useMemo(
    () => (writing ? [...told, { id: DRAFT_ID, campaignId: '', type: 'narration', visibility: 'public', content: writing, createdAt: '' } as GameEvent] : told),
    [told, writing]
  );
  const keys = useMemo(() => sceneKeys(visible), [visible]);
  const lastNarration = [...visible].reverse().find((e) => e.type === 'narration');
  const firstNarration = visible.find((e) => e.type === 'narration');
  const last = visible[visible.length - 1];

  // Narração nova: o começo dela sobe para o topo, para ler do início. O resto acompanha o fim.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const isDraft = last?.id === DRAFT_ID;
    if (isDraft && !readDraft.current) {
      readDraft.current = true;
      handled.current = false;
    } else if (readDraft.current) {
      // Quem rolou a tela enquanto o texto crescia fica onde está, também quando o texto final chega.
      const after = visible.slice(visible.findIndex((e) => e.id === lastNarration?.id) + 1);
      const stay = handled.current && !after.some((e) => ['player_action', 'roll_result', 'table_talk', 'whisper'].includes(e.type));
      if (!isDraft && !gmTyping) readDraft.current = false;
      if (stay) return;
    }
    // Conversa do grupo não tira ninguém do meio da leitura.
    if (last?.type === 'table_talk' && !firstPaint.current && box.scrollHeight - box.scrollTop - box.clientHeight > 240) return;
    const behavior = firstPaint.current ? 'instant' : 'smooth';
    firstPaint.current = false;
    // Avisos da mesa e mudanças na ficha depois da narração não tiram o leitor do começo dela.
    const since = visible.slice(visible.findIndex((e) => e.id === lastNarration?.id) + 1);
    const moved = since.some((e) => ['player_action', 'roll_result', 'table_talk', 'whisper'].includes(e.type));
    if (latestRef.current && last?.type !== 'player_action' && (!gmTyping || isDraft)) {
      const top = latestRef.current.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 16;
      const end = box.scrollHeight - box.clientHeight;
      box.scrollTo({ top: moved ? end : Math.min(top, end), behavior });
    } else {
      box.scrollTo({ top: box.scrollHeight, behavior });
    }
  }, [last?.id, gmTyping, failed, writing]);

  return (
    <div ref={scroller} onWheel={touch} onTouchMove={touch} onPointerDown={touch} onKeyDown={touch} className="min-h-0 flex-1 overflow-y-auto" role="log" aria-label="História">
      <div className="mx-auto w-full max-w-[44rem] space-y-6 px-5 py-6 sm:px-8 short:py-3">
        {visible.length === 0 && (
          <>
            <SceneImage title={sceneTitle} imageUrl={sceneImageUrl} cover={cover} />
            <p className="story-text" style={{ color: 'var(--story-muted)' }}>O Mestre espera o primeiro movimento. Escreva abaixo o que você faz.</p>
          </>
        )}
        {visible.map((ev) => {
          if (ev.type === 'narration' || ev.type === 'npc_dialogue') {
            const isLatest = ev.id === lastNarration?.id;
            return (
              <div key={keys.get(ev.id)} ref={isLatest ? latestRef : undefined}>
                {isLatest && <SceneImage title={sceneTitle} imageUrl={sceneImageUrl} cover={cover} />}
                <p className={`story-text ${ev.id === firstNarration?.id ? 'story-opening' : ''}`}>{withSpeech(ev.content)}</p>
                <Outcomes list={ev.metadata?.outcomes as Outcome[] | undefined} />
                <div className="mt-2 -ml-2 flex flex-wrap" style={{ color: 'var(--story-muted)' }}>
                  {onListen && ev.id !== DRAFT_ID && (
                    <button type="button" onClick={() => onListen(ev)} className="story-tool">
                        {speakingId !== ev.id ? <><Volume2 className="size-4" /> Ouvir</> : paused ? <><Play className="size-4" /> Continuar</> : <><Pause className="size-4" /> Pausar</>}
                      </button>
                  )}
                  {isLatest && ev.id !== DRAFT_ID && onUndo && <button type="button" onClick={onUndo} className="story-tool"><Undo2 className="size-4" /> Desfazer</button>}
                  {isLatest && ev.id !== DRAFT_ID && onRetry && <button type="button" onClick={onRetry} className="story-tool"><RefreshCw className="size-4" /> Outra versão</button>}
                </div>
              </div>
            );
          }
          if (ev.type === 'player_action') {
            return (
              <div key={ev.id} className="border-l-2 pl-4" style={{ borderColor: 'var(--story-accent)' }}>
                <p className="text-sm font-semibold" style={{ color: 'var(--story-accent)' }}>{ev.actorName || 'Jogador'}{ev.content.startsWith(TOLD) && ' conta'}</p>
                <p className="mt-0.5 text-base">{ev.content.startsWith(TOLD) ? ev.content.slice(TOLD.length) : ev.content}</p>
              </div>
            );
          }
          if (ev.type === 'table_talk') {
            return (
              <p key={ev.id} className="pl-4 text-base" style={{ color: 'var(--story-muted)' }}>
                <span className="font-semibold">{ev.actorName}</span> ao grupo: {ev.content}
              </p>
            );
          }
          if (ev.type === 'whisper') {
            return (
              <div key={ev.id} className="rounded-xl bg-violet-950 p-4 text-violet-100">
                <p className="flex items-center gap-2 text-sm font-semibold text-violet-300"><EyeOff className="size-4" /> Só você percebe</p>
                <p className="story-text mt-1.5 italic">{ev.content}</p>
              </div>
            );
          }
          if (ev.type === 'roll_result') {
            const roll = ev.metadata as unknown as Partial<DiceRollResult> | undefined;
            const degree = roll?.degree ? DEGREE[roll.degree] : undefined;
            return (
              <div key={ev.id} className="flex items-center gap-4 rounded-xl bg-night px-4 py-3 text-slate-100">
                <Dices className="size-5 shrink-0 text-slate-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-300">{roll?.reason ? `${ev.actorName}: ${roll.reason}` : ev.content}</p>
                  {degree && <p className={`font-semibold ${degree.className}`}>{String(ev.metadata?.detail ?? degree.label)}</p>}
                </div>
                {roll?.total !== undefined && (
                  <p className="text-right font-display text-3xl leading-none font-semibold">
                    {roll.total}
                    {roll.dc !== undefined && <span className="mt-1 block font-sans text-xs font-normal text-slate-400">de {roll.dc}</span>}
                  </p>
                )}
              </div>
            );
          }
          if (typeof ev.metadata?.card === 'string' && CARDS[ev.metadata.card]) {
            return <MomentCard key={ev.id} event={ev} action={levelAction?.(ev)} />;
          }
          const Icon = changeIcon(ev.content);
          return (
            <p key={ev.id} className="flex items-start gap-2.5 rounded-lg px-3.5 py-2.5 text-sm" style={{ background: 'var(--story-card)' }}>
              <Icon className="mt-0.5 size-4 shrink-0" style={{ color: 'var(--story-accent)' }} aria-hidden="true" /> {ev.content}
            </p>
          );
        })}
        {gmTyping && (
          <p role="status" className="flex items-center gap-2.5 font-story italic" style={{ color: 'var(--story-muted)' }}>
            <span className="lamp-glow size-2.5 rounded-full" style={{ background: 'var(--story-accent)' }} /> O Mestre está escrevendo
          </p>
        )}
        {!gmTyping && children}
      </div>
    </div>
  );
};
