import React, { useState } from 'react';
import type { AttributeKey, StoryRoles } from '@rpg/shared';
import {
  archetypesFor,
  ATTRIBUTE_KEYS,
  ATTRIBUTE_LABELS,
  ATTR_SCORE_MAX,
  ATTR_SCORE_MIN,
  POINT_BUY_TOTAL,
  scoreToModifier,
} from '@rpg/shared';
import { Dices, Minus, Plus, Sparkles } from 'lucide-react';
import { randomName } from '../lib/names';
import { Notice } from '../lib/ui';
import { Portrait } from './Portrait';
import { VoiceMicButton } from './VoiceMicButton';

interface CharacterCreatorProps {
  campaignSummary?: {
    id: string;
    title: string;
    theme: string;
    publicBriefing?: string;
    visualStyle?: string;
    roles?: StoryRoles;
  };
  onCreate: (payload: {
    name: string;
    archetypeId: string;
    race: string;
    appearance?: string;
    backstory?: string;
    personality?: string;
    attributeScores?: Record<AttributeKey, number>;
    proficientSkills?: string[];
    portraitUrl?: string;
  }) => void;
  submitLabel?: string;
  /** Entra depois da ficha, antes do botão de concluir. */
  children?: React.ReactNode;
}

export const CharacterCreator: React.FC<CharacterCreatorProps> = ({ campaignSummary, onCreate, submitLabel = 'Entrar na história', children }) => {
  const archetypes = archetypesFor(campaignSummary?.roles);
  const [selectedArchetype, setSelectedArchetype] = useState(archetypes[0]);
  const [name, setName] = useState('');
  const [race, setRace] = useState('Humano');
  const [appearance, setAppearance] = useState('');
  const [backstory, setBackstory] = useState('');
  const [concept, setConcept] = useState('');
  const [scores, setScores] = useState<Record<AttributeKey, number>>(archetypes[0].suggestedScores);
  const [explanations, setExplanations] = useState<Partial<Record<AttributeKey, string>>>({});
  const [tacticalTip, setTacticalTip] = useState<string | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);

  const [portraitUrl, setPortraitUrl] = useState<string | undefined>(undefined);
  const [generatingPortrait, setGeneratingPortrait] = useState(false);
  const [generatingFullChar, setGeneratingFullChar] = useState(false);

  const totalUsed = ATTRIBUTE_KEYS.reduce((sum, k) => sum + (scores[k] ?? 10), 0);
  const remaining = POINT_BUY_TOTAL - totalUsed;

  const handleSelectArchetype = (arch: (typeof archetypes)[number]) => {
    setSelectedArchetype(arch);
    setScores({ ...arch.suggestedScores });
    setExplanations({});
    setTacticalTip(null);
  };

  const adjustScore = (key: AttributeKey, delta: number) => {
    setScores((prev) => {
      const current = prev[key] ?? 10;
      const next = Math.max(ATTR_SCORE_MIN, Math.min(ATTR_SCORE_MAX, current + delta));
      return { ...prev, [key]: next };
    });
  };

  const handleAISuggest = async () => {
    setSuggesting(true);
    setSuggestError(null);
    try {
      const res = await fetch('/api/ai/suggest-build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          concept: concept || backstory || selectedArchetype.tagline,
          archetypeId: selectedArchetype.id,
          campaignId: campaignSummary?.id,
          theme: campaignSummary?.theme,
          publicBriefing: campaignSummary?.publicBriefing,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setScores(data.attributeScores);
        setExplanations(data.explanations);
        setTacticalTip(data.tacticalTip);
      } else {
        setSuggestError(data.error || 'Não foi possível consultar a IA.');
      }
    } catch {
      setSuggestError('Sem conexão com o servidor.');
    } finally {
      setSuggesting(false);
    }
  };

  const handleGeneratePortrait = async () => {
    setGeneratingPortrait(true);
    try {
      const res = await fetch('/api/ai/generate-portrait', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name || 'Aventureiro',
          race,
          archetype: selectedArchetype.name,
          appearance: appearance || 'olhar determinado',
          theme: campaignSummary?.theme || 'Fantasia Sombria',
          visualStyle: campaignSummary?.visualStyle,
        }),
      });
      const data = (await res.json()) as { portraitUrl?: string; error?: string };
      if (data.portraitUrl) setPortraitUrl(data.portraitUrl);
      else setSuggestError(data.error || 'O retrato não pôde ser gerado agora.');
    } catch {
      setSuggestError('Sem conexão com o servidor.');
    } finally {
      setGeneratingPortrait(false);
    }
  };

  const handleGenerateFullCharacter = async () => {
    setGeneratingFullChar(true);
    setSuggestError(null);
    try {
      const res = await fetch('/api/ai/generate-character', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignId: campaignSummary?.id,
          theme: campaignSummary?.theme,
          publicBriefing: campaignSummary?.publicBriefing,
          idea: concept || appearance || backstory || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSuggestError(data.error || 'Não foi possível gerar o personagem com a IA.');
        return;
      }
      if (data.name) setName(data.name);
      if (data.race) setRace(data.race);
      if (data.archetypeId) {
        const found = archetypes.find((a) => a.id === data.archetypeId);
        if (found) setSelectedArchetype(found);
      }
      if (data.appearance) setAppearance(data.appearance);
      if (data.backstory) setBackstory(data.backstory);
      if (data.attributeScores) setScores(data.attributeScores);
      if (data.explanations) setExplanations(data.explanations);
      if (data.tacticalTip) setTacticalTip(data.tacticalTip);
      if (data.portraitUrl) {
        setPortraitUrl(data.portraitUrl);
      }
    } catch {
      setSuggestError('Sem conexão com o servidor.');
    } finally {
      setGeneratingFullChar(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || remaining !== 0) return;
    onCreate({
      name: name.trim(),
      archetypeId: selectedArchetype.id,
      race: race.trim() || 'Humano',
      appearance: appearance.trim() || undefined,
      backstory: backstory.trim() || undefined,
      attributeScores: scores,
      proficientSkills: selectedArchetype.defaultSkills,
      portraitUrl,
    });
  };

  const conMod = scoreToModifier(scores.CON);
  const desMod = scoreToModifier(scores.DES);
  const sabMod = scoreToModifier(scores.SAB);
  const intMod = scoreToModifier(scores.INT);
  const previewHp = Math.max(8, selectedArchetype.baseHp + conMod * 2);
  const previewPe = Math.max(4, selectedArchetype.basePe + Math.max(0, intMod, sabMod));

  const signed = (n: number) => (n >= 0 ? `+${n}` : String(n));

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      <div>
        <label htmlFor="hero-name" className="field-label">Nome</label>
        <div className="flex gap-2">
          <input id="hero-name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className="field min-w-0" />
          <button type="button" onClick={() => setName(randomName())} className="btn btn-quiet shrink-0"><Dices className="size-5" /> Sortear</button>
        </div>
      </div>

      <fieldset>
        <legend className="field-label">O que você faz bem?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {archetypes.map((arch) => (
            <button key={arch.id} type="button" aria-pressed={arch.id === selectedArchetype.id} onClick={() => handleSelectArchetype(arch)} className="rounded-xl border border-line p-4 text-left aria-pressed:border-lamp aria-pressed:bg-raised">
              <span className="font-display text-xl leading-tight font-semibold">{arch.name}</span>
              <span className="mt-0.5 block text-sm text-slate-300">{arch.tagline}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <section className="rounded-xl bg-panel p-4">
        <label htmlFor="hero-idea" className="field-label">Ou deixe a IA criar</label>
        <div className="flex gap-2">
          <input id="hero-idea" value={concept} onChange={(e) => setConcept(e.target.value)} placeholder="Ex.: arqueira que tem medo de altura" className="field min-w-0" />
          <VoiceMicButton onTranscript={(t) => setConcept((prev) => (prev ? `${prev} ${t}` : t))} />
        </div>
        <button type="button" disabled={generatingFullChar} onClick={handleGenerateFullCharacter} className="btn btn-quiet mt-3 w-full"><Sparkles className="size-4 text-lamp" /> {generatingFullChar ? 'Criando…' : 'Criar com a IA'}</button>
      </section>
      {suggestError && <Notice tone="error">{suggestError}</Notice>}

      <details className="fold" open={Boolean(portraitUrl) || undefined}>
        <summary>Aparência e passado <span>opcional</span></summary>
        <div className="space-y-4 pb-5">
          <div className="flex items-center gap-4">
            <Portrait name={name || '?'} url={portraitUrl} className="size-24 shrink-0 rounded-xl text-3xl" />
            <button type="button" disabled={generatingPortrait} onClick={handleGeneratePortrait} className="btn btn-quiet">{generatingPortrait ? 'Desenhando…' : portraitUrl ? 'Desenhar outro' : 'Desenhar retrato'}</button>
          </div>
          <div>
            <label htmlFor="hero-race" className="field-label">Povo</label>
            <input id="hero-race" value={race} onChange={(e) => setRace(e.target.value)} placeholder="Humano, elfo, androide" className="field" />
          </div>
          <div>
            <label htmlFor="hero-looks" className="field-label">Aparência</label>
            <div className="flex gap-2">
              <input id="hero-looks" value={appearance} onChange={(e) => setAppearance(e.target.value)} className="field min-w-0" />
              <VoiceMicButton onTranscript={(t) => setAppearance((prev) => (prev ? `${prev} ${t}` : t))} />
            </div>
          </div>
          <div>
            <label htmlFor="hero-past" className="field-label">De onde você veio e o que procura</label>
            <div className="flex items-start gap-2">
              <textarea id="hero-past" rows={3} value={backstory} onChange={(e) => setBackstory(e.target.value)} className="field min-w-0" />
              <VoiceMicButton onTranscript={(t) => setBackstory((prev) => (prev ? `${prev} ${t}` : t))} />
            </div>
          </div>
        </div>
      </details>

      <details className="fold" open={remaining !== 0 || undefined}>
        <summary>Atributos <span>{remaining === 0 ? 'já distribuídos' : remaining > 0 ? `faltam ${remaining}` : `${-remaining} a mais`}</span></summary>
        <div className="pb-5">
          <button type="button" disabled={suggesting} onClick={handleAISuggest} className="btn btn-quiet"><Sparkles className="size-4 text-lamp" /> {suggesting ? 'Pensando…' : 'Distribuir com a IA'}</button>
          {tacticalTip && <p className="mt-3 text-sm text-slate-300">{tacticalTip}</p>}
          <ul className="mt-3 divide-y divide-line">
            {ATTRIBUTE_KEYS.map((k) => (
              <li key={k} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{ATTRIBUTE_LABELS[k].name} <span className="text-lamp">{signed(scoreToModifier(scores[k]))}</span></p>
                  <p className="text-sm text-slate-400">{explanations[k] || ATTRIBUTE_LABELS[k].desc}</p>
                </div>
                <button type="button" aria-label={`Diminuir ${ATTRIBUTE_LABELS[k].name}`} disabled={scores[k] <= ATTR_SCORE_MIN} onClick={() => adjustScore(k, -1)} className="btn btn-quiet size-11 px-0"><Minus className="size-4" /></button>
                <span className="w-7 text-center font-display text-2xl font-semibold">{scores[k]}</span>
                <button type="button" aria-label={`Aumentar ${ATTRIBUTE_LABELS[k].name}`} disabled={scores[k] >= ATTR_SCORE_MAX} onClick={() => adjustScore(k, 1)} className="btn btn-quiet size-11 px-0"><Plus className="size-4" /></button>
              </li>
            ))}
          </ul>
        </div>
      </details>

      {children}

      <div className="sticky bottom-0 -mx-4 border-t border-line bg-night px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-md:bottom-[var(--bottom-nav,0px)]">
        <p className="mb-2 text-center text-sm text-slate-300">Vida {previewHp}, energia {previewPe}, reflexos {10 + desMod + selectedArchetype.armorBonus}</p>
        <button type="submit" disabled={!name.trim() || remaining !== 0} className="btn btn-primary min-h-12 w-full text-base">
          {!name.trim() ? 'Escolha um nome' : remaining > 0 ? `Distribua mais ${remaining} pontos` : remaining < 0 ? `Tire ${-remaining} pontos` : submitLabel}
        </button>
      </div>
    </form>
  );
};
