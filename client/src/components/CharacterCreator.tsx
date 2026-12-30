import React, { useState } from 'react';
import type { AttributeKey } from '@rpg/shared';
import {
  ARCHETYPES,
  ATTRIBUTE_KEYS,
  ATTRIBUTE_LABELS,
  ATTR_SCORE_MAX,
  ATTR_SCORE_MIN,
  POINT_BUY_TOTAL,
  scoreToModifier,
} from '@rpg/shared';
import {
  BookOpen,
  Check,
  HelpCircle,
  Image as ImageIcon,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import { VoiceMicButton } from './VoiceMicButton';

interface CharacterCreatorProps {
  campaignSummary?: {
    id: string;
    title: string;
    theme: string;
    publicBriefing?: string;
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
}

export const CharacterCreator: React.FC<CharacterCreatorProps> = ({ campaignSummary, onCreate }) => {
  const [selectedArchetype, setSelectedArchetype] = useState(ARCHETYPES[0]);
  const [name, setName] = useState('');
  const [race, setRace] = useState('Humano');
  const [appearance, setAppearance] = useState('');
  const [backstory, setBackstory] = useState('');
  const [concept, setConcept] = useState('');
  const [scores, setScores] = useState<Record<AttributeKey, number>>(ARCHETYPES[0].suggestedScores);
  const [explanations, setExplanations] = useState<Partial<Record<AttributeKey, string>>>({});
  const [tacticalTip, setTacticalTip] = useState<string | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);

  const [portraitUrl, setPortraitUrl] = useState<string | undefined>(undefined);
  const [generatingPortrait, setGeneratingPortrait] = useState(false);
  const [generatingFullChar, setGeneratingFullChar] = useState(false);
  const [imgLoading, setImgLoading] = useState(false);

  const totalUsed = ATTRIBUTE_KEYS.reduce((sum, k) => sum + (scores[k] ?? 10), 0);
  const remaining = POINT_BUY_TOTAL - totalUsed;

  const handleSelectArchetype = (arch: (typeof ARCHETYPES)[number]) => {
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
          appearance: appearance || 'capa de viagem e olhar determinado',
          theme: campaignSummary?.theme || 'Fantasia Sombria',
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { portraitUrl?: string };
        if (data.portraitUrl) {
          setImgLoading(true);
          setPortraitUrl(data.portraitUrl);
        }
      }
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
        const found = ARCHETYPES.find((a) => a.id === data.archetypeId);
        if (found) setSelectedArchetype(found);
      }
      if (data.appearance) setAppearance(data.appearance);
      if (data.backstory) setBackstory(data.backstory);
      if (data.attributeScores) setScores(data.attributeScores);
      if (data.explanations) setExplanations(data.explanations);
      if (data.tacticalTip) setTacticalTip(data.tacticalTip);
      if (data.portraitUrl) {
        setImgLoading(true);
        setPortraitUrl(data.portraitUrl);
      }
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

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-10">
      {/* Campaign Summary Card */}
      {campaignSummary && (
        <div className="rounded-2xl bg-gradient-to-br from-[#1f263a] to-[#131722] border border-[#d4a853]/45 p-4 shadow-lg">
          <div className="flex items-center gap-2 text-[#d4a853] text-[11px] font-bold uppercase tracking-widest">
            <BookOpen className="w-3.5 h-3.5" /> Sobre Esta Mesa · {campaignSummary.theme}
          </div>
          <h2 className="font-display text-lg text-[#f3d48b] mt-1">{campaignSummary.title}</h2>
          <p className="text-xs text-slate-200 mt-1.5 leading-relaxed">
            {campaignSummary.publicBriefing ||
              'Prepare seu personagem! As sugestões da IA abaixo já consideram o estilo desta campanha.'}
          </p>
        </div>
      )}

      {/* Full AI Auto-Generation Banner */}
      <div className="rounded-2xl bg-[#131722] border border-[#d4a853]/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-bold text-[#f3d48b]">Quer começar rápido?</div>
          <div className="text-[11px] text-slate-400">
            A IA cria nome, raça, classe, história, 84 pontos e retrato combinando com a mesa.
          </div>
        </div>
        <button
          type="button"
          disabled={generatingFullChar}
          onClick={handleGenerateFullCharacter}
          className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#d4a853] to-[#b8862d] disabled:opacity-60 text-[#0b0d12] font-bold text-xs flex items-center justify-center gap-1.5 shrink-0 shadow"
        >
          <Sparkles className={`w-4 h-4 ${generatingFullChar ? 'animate-spin' : ''}`} />
          {generatingFullChar ? 'Criando ficha e retrato...' : 'Gerar Ficha & Aparência c/ IA'}
        </button>
      </div>

      {/* Step 1: Archetypes */}
      <div className="space-y-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          1. Escolha seu Arquétipo
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {ARCHETYPES.map((arch) => {
            const active = arch.id === selectedArchetype.id;
            return (
              <button
                type="button"
                key={arch.id}
                onClick={() => handleSelectArchetype(arch)}
                className={`text-left rounded-xl p-3.5 border transition ${
                  active
                    ? 'bg-[#1c2335] border-[#d4a853] shadow-md shadow-amber-950/30'
                    : 'bg-[#131722] border-slate-800 hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-display text-sm font-bold text-[#f3d48b]">{arch.name}</span>
                  {active && <Check className="w-4 h-4 text-[#d4a853]" />}
                </div>
                <p className="text-xs text-slate-300 mt-1">{arch.tagline}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 2: Identity & Portrait Preview */}
      <div className="space-y-3 rounded-xl bg-[#131722] border border-slate-800 p-3.5">
        <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 block">
          2. Identidade & Aparência
        </label>
        <div className="grid grid-cols-2 gap-2.5">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nome (ex: Kaelen)"
            className="bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-lg px-3 py-2 text-sm text-white outline-none"
          />
          <input
            type="text"
            value={race}
            onChange={(e) => setRace(e.target.value)}
            placeholder="Raça (Humano, Elfo, Anão...)"
            className="bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-lg px-3 py-2 text-sm text-white outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={appearance}
            onChange={(e) => setAppearance(e.target.value)}
            placeholder="Descreva sua aparência (ou fale no mic)"
            className="flex-1 bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-lg px-3 py-2 text-sm text-white outline-none"
          />
          <VoiceMicButton
            onTranscript={(t) => setAppearance((prev) => (prev ? `${prev} ${t}` : t))}
          />
        </div>

        {/* Portrait Preview Box */}
        <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3 flex items-center gap-3">
          {portraitUrl ? (
            <div className="relative w-20 h-24 rounded-xl overflow-hidden border-2 border-[#d4a853]/70 shrink-0 bg-[#171c29]">
              <img
                src={portraitUrl}
                alt="Prévia do personagem"
                onLoad={() => setImgLoading(false)}
                onError={() => setImgLoading(false)}
                className="w-full h-full object-cover object-top"
              />
              {imgLoading && (
                <div className="absolute inset-0 bg-black/70 flex items-center justify-center text-[10px] text-[#f3d48b] font-semibold text-center px-1">
                  Desenhando...
                </div>
              )}
            </div>
          ) : (
            <div className="w-20 h-24 rounded-xl bg-[#171c29] border border-dashed border-slate-700 flex items-center justify-center text-slate-500 shrink-0">
              <ImageIcon className="w-7 h-7" />
            </div>
          )}
          <div className="flex-1 space-y-1.5">
            <div className="text-xs text-slate-300 font-medium">
              {imgLoading
                ? 'Renderizando retrato...'
                : portraitUrl
                ? 'Gostou da aparência?'
                : 'Visualize seu personagem antes de confirmar'}
            </div>
            <button
              type="button"
              disabled={generatingPortrait || imgLoading}
              onClick={handleGeneratePortrait}
              className="px-3 py-1.5 rounded-lg bg-[#1c2233] hover:bg-[#252d42] disabled:opacity-60 border border-[#d4a853]/40 text-[#f3d48b] text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generatingPortrait || imgLoading ? 'animate-spin' : ''}`} />
              {generatingPortrait || imgLoading
                ? 'Gerando retrato...'
                : portraitUrl
                ? 'Gerar Outra Aparência'
                : 'Gerar Aparência'}
            </button>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <textarea
            rows={2}
            value={backstory}
            onChange={(e) => setBackstory(e.target.value)}
            placeholder="Breve história ou motivação (opcional)"
            className="flex-1 bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-lg px-3 py-2 text-sm text-white outline-none resize-none"
          />
          <VoiceMicButton
            onTranscript={(t) => setBackstory((prev) => (prev ? `${prev} ${t}` : t))}
          />
        </div>
      </div>

      {/* Step 3: 84-Point Distribution + AI Suggestion */}
      <div className="rounded-xl bg-[#131722] border border-[#d4a853]/30 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            3. Distribuição (84 Pontos)
          </span>
          <span
            className={`text-xs font-bold px-2.5 py-1 rounded-full border ${
              remaining === 0
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                : remaining > 0
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
            }`}
          >
            {remaining === 0
              ? '84 / 84 OK'
              : remaining > 0
              ? `Faltam ${remaining} pts`
              : `Excedeu ${Math.abs(remaining)} pts`}
          </span>
        </div>

        {/* AI Suggestion Box */}
        <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-2.5 space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={concept}
              onChange={(e) => setConcept(e.target.value)}
              placeholder="Estilo (ex: arqueiro furtivo, médico...)"
              className="flex-1 bg-[#131722] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#d4a853]"
            />
            <VoiceMicButton
              onTranscript={(t) => setConcept((prev) => (prev ? `${prev} ${t}` : t))}
            />
            <button
              type="button"
              disabled={suggesting}
              onClick={handleAISuggest}
              className="px-3 py-1.5 rounded-lg bg-[#d4a853]/20 hover:bg-[#d4a853]/30 border border-[#d4a853]/50 text-[#f3d48b] text-xs font-semibold flex items-center gap-1.5 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {suggesting ? 'Pensando...' : 'Sugerir c/ IA'}
            </button>
          </div>
          {suggestError && (
            <p className="text-[11px] text-rose-200 bg-rose-950/40 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
              {suggestError}
            </p>
          )}
          {tacticalTip && (
            <p className="text-[11px] text-amber-200/90 bg-amber-950/30 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
              <strong>Dica da IA:</strong> {tacticalTip}
            </p>
          )}
        </div>

        {/* 6 Attribute Steppers */}
        <div className="space-y-2">
          {ATTRIBUTE_KEYS.map((k) => {
            const val = scores[k];
            const mod = scoreToModifier(val);
            const info = ATTRIBUTE_LABELS[k];
            const aiText = explanations[k];
            return (
              <div key={k} className="rounded-xl bg-[#0b0d12] border border-slate-800/90 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-display text-sm font-bold text-[#f3d48b]">{k}</span>
                      <span className="text-xs font-medium text-white">{info.name}</span>
                      <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-[#1c2233] text-[#d4a853]">
                        {mod >= 0 ? `+${mod}` : mod}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5 flex items-start gap-1">
                      <HelpCircle className="w-3 h-3 shrink-0 mt-0.5 text-slate-500" />
                      <span>{aiText || info.desc}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustScore(k, -1)}
                      disabled={val <= ATTR_SCORE_MIN}
                      className="w-7 h-7 rounded-lg bg-[#1c2233] hover:bg-[#252d42] disabled:opacity-30 flex items-center justify-center"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="w-7 text-center font-display text-base font-bold text-white">{val}</span>
                    <button
                      type="button"
                      onClick={() => adjustScore(k, 1)}
                      disabled={val >= ATTR_SCORE_MAX}
                      className="w-7 h-7 rounded-lg bg-[#1c2233] hover:bg-[#252d42] disabled:opacity-30 flex items-center justify-center"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Live Defenses & Vitals Preview */}
        <div className="grid grid-cols-5 gap-1.5 text-center pt-1">
          <div className="rounded-lg bg-[#0b0d12] border border-rose-500/30 py-1.5">
            <div className="text-[9px] text-rose-300 uppercase">PV</div>
            <div className="font-bold text-xs">{previewHp}</div>
          </div>
          <div className="rounded-lg bg-[#0b0d12] border border-sky-500/30 py-1.5">
            <div className="text-[9px] text-sky-300 uppercase">PE</div>
            <div className="font-bold text-xs">{previewPe}</div>
          </div>
          <div className="rounded-lg bg-[#0b0d12] border border-[#d4a853]/30 py-1.5">
            <div className="text-[9px] text-[#d4a853] uppercase">Fortitude</div>
            <div className="font-bold text-xs">{10 + conMod}</div>
          </div>
          <div className="rounded-lg bg-[#0b0d12] border border-[#d4a853]/30 py-1.5">
            <div className="text-[9px] text-[#d4a853] uppercase">Reflexos</div>
            <div className="font-bold text-xs">{10 + desMod + selectedArchetype.armorBonus}</div>
          </div>
          <div className="rounded-lg bg-[#0b0d12] border border-[#d4a853]/30 py-1.5">
            <div className="text-[9px] text-[#d4a853] uppercase">Vontade</div>
            <div className="font-bold text-xs">{10 + sabMod}</div>
          </div>
        </div>
      </div>

      <button
        type="submit"
        disabled={!name.trim() || remaining !== 0}
        className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#d4a853] to-[#b8862d] text-[#0b0d12] font-bold text-sm flex items-center justify-center gap-2 shadow-lg disabled:opacity-40 active:scale-[0.99] transition"
      >
        <UserPlus className="w-4 h-4" />
        {remaining !== 0
          ? `Ajuste os atributos para 84 pontos (${totalUsed}/84)`
          : 'Confirmar Ficha e Marcar Pronto'}
      </button>
    </form>
  );
};
