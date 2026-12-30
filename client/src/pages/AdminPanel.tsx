import React, { useEffect, useState } from 'react';
import type {
  AIConfigPublic,
  AIKeyPoolItemPublic,
  AIProviderName,
  AIUsageLog,
  AdminXRayState,
  CampaignPhase,
  CampaignSummaryInfo,
  ImageProviderName,
  VoiceProviderName,
} from '@rpg/shared';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  Image as ImageIcon,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useGameSocket } from '../hooks/useGameSocket';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';
import { NarrativeFeed } from '../components/NarrativeFeed';

interface AdminPanelProps {
  onNavigate: (path: string) => void;
}

type NavSection = 'live' | 'campaigns' | 'xray' | 'settings';
type SettingsSubTab = 'ia' | 'images' | 'voice' | 'logs';

const PHASE_LABELS: Record<CampaignPhase, string> = {
  session_zero: 'Sessão Zero',
  char_creation: 'Criar Fichas',
  active: 'Em Jogo',
  paused: 'Pausada',
};

const PROVIDER_META: Array<{ id: AIProviderName; label: string; subtitle: string }> = [
  { id: 'nvidia', label: 'NVIDIA NIM', subtitle: 'Pool + Proxy CF' },
  { id: 'anthropic', label: 'Claude', subtitle: 'Anthropic Pro' },
  { id: 'gemini', label: 'Gemini', subtitle: 'Google AI' },
  { id: 'openai', label: 'OpenAI', subtitle: 'GPT / Local' },
  { id: 'mock', label: 'Mock', subtitle: 'Offline' },
];

export const AdminPanel: React.FC<AdminPanelProps> = ({ onNavigate }) => {
  const [navSection, setNavSection] = useState<NavSection>('live');
  const [settingsTab, setSettingsTab] = useState<SettingsSubTab>('ia');

  const [campaigns, setCampaigns] = useState<CampaignSummaryInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [newTitle, setNewTitle] = useState('');
  const [newTheme, setNewTheme] = useState('Fantasia Sombria e Mistério');
  const [newTone, setNewTone] = useState('Misterioso e envolvente');
  const [newBaseIdea, setNewBaseIdea] = useState('');
  const [newLimits, setNewLimits] = useState('');
  const [newBriefing, setNewBriefing] = useState('');
  const [generatedPremise, setGeneratedPremise] = useState<Record<string, unknown> | null>(null);
  const [generatingPremise, setGeneratingPremise] = useState(false);

  const [aiTestResult, setAiTestResult] = useState<{
    ok: boolean;
    provider?: string;
    model?: string;
    latencyMs?: number;
    reply?: string;
    error?: string;
  } | null>(null);
  const [testingAI, setTestingAI] = useState(false);
  const [geminiModels, setGeminiModels] = useState<Array<{ id: string; displayName: string }>>([]);
  const [nvidiaModels, setNvidiaModels] = useState<string[]>([]);
  const [keyPool, setKeyPool] = useState<AIKeyPoolItemPublic[]>([]);
  const [newPoolKeys, setNewPoolKeys] = useState('');
  const [showAddKeys, setShowAddKeys] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);

  const [qrInfo, setQrInfo] = useState<{ joinUrl: string; roomCode: string; qrDataUrl: string } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [xray, setXray] = useState<AdminXRayState | null>(null);
  const [aiConfig, setAiConfig] = useState<AIConfigPublic | null>(null);
  const [usageLogs, setUsageLogs] = useState<AIUsageLog[]>([]);
  const [manualText, setManualText] = useState('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Key inputs (only sent when non-empty)
  const [openaiKey, setOpenaiKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('https://api.openai.com/v1');
  const [nvidiaBaseUrl, setNvidiaBaseUrl] = useState('https://integrate.api.nvidia.com/v1');
  const [masterModel, setMasterModel] = useState('');
  const [fastModel, setFastModel] = useState('');
  const [imageProvider, setImageProvider] = useState<ImageProviderName>('pollinations');
  const [comfyuiUrl, setComfyuiUrl] = useState('http://127.0.0.1:8188');
  const [comfyuiCheckpoint, setComfyuiCheckpoint] = useState('');
  const [comfyStatus, setComfyStatus] = useState<{ online: boolean; checkpoints: string[] } | null>(null);
  const [testImgUrl, setTestImgUrl] = useState<string | null>(null);
  const [testingImg, setTestingImg] = useState(false);
  const [voiceProvider, setVoiceProvider] = useState<VoiceProviderName>('gemini');
  const [voiceName, setVoiceName] = useState('Charon');
  const [voiceRate, setVoiceRate] = useState('+0%');
  const [voiceStyle, setVoiceStyle] = useState('mystery');

  const voice = useVoiceNarrator({
    storageKey: 'rpg_admin_voice_enabled',
    defaultEnabled: true,
  });

  const showBanner = (text: string, type: 'ok' | 'err' = 'ok') => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 5000);
  };

  const { state, gmTyping, triggerGM, sendManualNarration, resolveRound, advanceCombatTurn } = useGameSocket({
    campaignId: selectedId || undefined,
    admin: true,
  });

  const latestNarrationEvent = [...(state?.events || [])]
    .reverse()
    .find((e) => e.type === 'narration' || e.type === 'npc_dialogue');

  useEffect(() => {
    voice.autoNarrate(latestNarrationEvent);
  }, [latestNarrationEvent?.id, voice.autoNarrate]);

  const loadAll = async () => {
    const [cRes, cfgRes, logsRes, poolRes] = await Promise.all([
      fetch('/api/admin/campaigns'),
      fetch('/api/admin/config'),
      fetch('/api/admin/usage'),
      fetch('/api/admin/key-pool?provider=nvidia'),
    ]);
    const cList = (await cRes.json()) as CampaignSummaryInfo[];
    setCampaigns(cList);
    if (!selectedId && cList.length > 0) setSelectedId(cList[0].id);

    const cfg = (await cfgRes.json()) as AIConfigPublic;
    setAiConfig(cfg);
    setMasterModel(cfg.masterModel);
    setFastModel(cfg.fastModel);
    setOpenaiBaseUrl(cfg.openaiBaseUrl || 'https://api.openai.com/v1');
    setNvidiaBaseUrl(cfg.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1');
    setImageProvider(cfg.imageProvider || 'pollinations');
    setComfyuiUrl(cfg.comfyuiUrl || 'http://127.0.0.1:8188');
    setComfyuiCheckpoint(cfg.comfyuiCheckpoint || '');
    setVoiceProvider(cfg.voiceProvider || 'gemini');
    setVoiceName(cfg.voiceName || 'Charon');
    setVoiceRate(cfg.voiceRate || '+0%');
    setVoiceStyle(cfg.voiceStyle || 'mystery');

    setUsageLogs(await logsRes.json());
    setKeyPool(await poolRes.json());
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    fetch(`/api/admin/campaigns/${selectedId}/qrcode`)
      .then((r) => r.json())
      .then(setQrInfo);
    fetch(`/api/admin/campaigns/${selectedId}/xray`)
      .then((r) => r.json())
      .then(setXray);
  }, [selectedId, state?.events.length]);

  const handleGeneratePremise = async (mode: 'develop' | 'surprise') => {
    setGeneratingPremise(true);
    try {
      const res = await fetch('/api/admin/generate-premise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          title: newTitle,
          theme: newTheme,
          tone: newTone,
          baseIdea: newBaseIdea,
          contentLimits: newLimits,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setNewTitle(data.title || '');
        setNewTheme(data.theme || '');
        setNewBriefing(data.publicBriefing || '');
        setGeneratedPremise(data);
        showBanner('Premissa gerada pela IA! Revise e clique em Criar Sala.');
      } else {
        showBanner(data.error || 'Erro da IA. Verifique Configurações → Inteligência Artificial.', 'err');
      }
    } finally {
      setGeneratingPremise(false);
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/admin/campaigns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle || 'Crônicas de Valenmoor',
        theme: newTheme,
        publicBriefing: newBriefing,
        contentLimits: newLimits,
        ...(generatedPremise || {}),
      }),
    });
    const created = (await res.json()) as CampaignSummaryInfo;
    setCampaigns((prev) => [created, ...prev]);
    setSelectedId(created.id);
    setNewTitle('');
    setNewBaseIdea('');
    setNewBriefing('');
    setGeneratedPremise(null);
    setNavSection('live');
    showBanner(`Sala [${created.roomCode}] "${created.title}" criada e aberta!`);
  };

  const handleQuickProviderSwitch = async (provider: AIProviderName) => {
    const defaultModels: Record<AIProviderName, { master: string; fast: string }> = {
      nvidia: {
        master: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        fast: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      },
      anthropic: {
        master: 'claude-sonnet-4-5-20250929',
        fast: 'claude-3-5-haiku-latest',
      },
      gemini: {
        master: 'gemini-3.5-flash-lite',
        fast: 'gemini-3.5-flash-lite',
      },
      openai: {
        master: 'gpt-4o',
        fast: 'gpt-4o-mini',
      },
      mock: {
        master: 'mock-gm-v1',
        fast: 'mock-gm-v1',
      },
    };
    const chosen = defaultModels[provider];
    const res = await fetch('/api/admin/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultProvider: provider,
        masterModel: chosen.master,
        fastModel: chosen.fast,
      }),
    });
    const updated = (await res.json()) as AIConfigPublic;
    setAiConfig(updated);
    setMasterModel(updated.masterModel);
    setFastModel(updated.fastModel);
    setAiTestResult(null);
    showBanner(`Provedor alterado para ${provider.toUpperCase()} (${updated.masterModel}). Memória preservada!`);
  };

  const handleSaveConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const res = await fetch('/api/admin/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        masterModel,
        fastModel,
        openaiBaseUrl,
        nvidiaBaseUrl,
        imageProvider,
        comfyuiUrl,
        comfyuiCheckpoint,
        voiceProvider,
        voiceName,
        voiceRate,
        voiceStyle,
        openaiKey: openaiKey || undefined,
        geminiKey: geminiKey || undefined,
        anthropicKey: anthropicKey || undefined,
      }),
    });
    const updated = (await res.json()) as AIConfigPublic;
    setAiConfig(updated);
    setOpenaiKey('');
    setGeminiKey('');
    setAnthropicKey('');
    showBanner('Configurações salvas com segurança no servidor.');
  };

  const handlePhaseChange = async (phase: CampaignPhase) => {
    if (!selectedId) return;
    await fetch(`/api/admin/campaigns/${selectedId}/phase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phase }),
    });
    loadAll();
  };

  const activeProvider: AIProviderName = aiConfig?.defaultProvider || 'nvidia';
  const activePoolKeys = keyPool.filter((k) => k.active).length;
  const isCloudflareProxy =
    Boolean(nvidiaBaseUrl) && !nvidiaBaseUrl.includes('integrate.api.nvidia.com');
  const activeCampaign = campaigns.find((c) => c.id === selectedId) || state?.campaign;

  // Usage KPIs
  const totalTokens = usageLogs.reduce((acc, l) => acc + l.inputTokens + l.outputTokens, 0);
  const avgLatency =
    usageLogs.length > 0
      ? Math.round(usageLogs.reduce((acc, l) => acc + l.latencyMs, 0) / usageLogs.length)
      : 0;

  return (
    <div className="min-h-screen bg-[#0b0d12] text-[#f3efe6] flex flex-col lg:flex-row">
      {/* Left Sidebar */}
      <aside className="lg:w-64 lg:min-h-screen bg-[#111520] border-b lg:border-b-0 lg:border-r border-slate-800/80 flex flex-col justify-between shrink-0">
        <div className="p-4 space-y-5">
          {/* Brand */}
          <div className="flex items-center justify-between lg:block">
            <div>
              <div className="font-display text-lg font-bold text-[#f3d48b] tracking-wide">
                AI RPG MASTER
              </div>
              <div className="text-[11px] text-slate-400">Painel do Anfitrião</div>
            </div>
          </div>

          {/* Active Room Selector */}
          <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Sala Ativa
              </span>
              {state?.campaign && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#d4a853]/15 text-[#f3d48b] font-semibold">
                  {PHASE_LABELS[state.campaign.phase]}
                </span>
              )}
            </div>
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="w-full bg-[#131722] border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#d4a853]"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  [{c.roomCode}] {c.title}
                </option>
              ))}
            </select>
          </div>

          {/* Navigation */}
          <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1.5">
            {[
              { id: 'live' as NavSection, label: 'Mesa ao Vivo', icon: Play },
              { id: 'campaigns' as NavSection, label: 'Campanhas', icon: FolderKanban },
              { id: 'xray' as NavSection, label: 'Raio-X do Mestre', icon: EyeOff },
              { id: 'settings' as NavSection, label: 'Configurações', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = navSection === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setNavSection(item.id)}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition text-left ${
                    active
                      ? 'bg-[#d4a853] text-[#0b0d12] shadow-sm'
                      : 'text-slate-300 hover:bg-[#1a2030] hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer: AI Health + Preview */}
        <div className="p-4 border-t border-slate-800/80 space-y-2.5">
          <button
            onClick={() => {
              setNavSection('settings');
              setSettingsTab('ia');
            }}
            className="w-full rounded-xl bg-[#0b0d12] border border-slate-800 hover:border-slate-700 p-2.5 text-left transition"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="uppercase">{activeProvider}</span>
              {activeProvider === 'nvidia' && (
                <span className="text-[10px] text-emerald-300 ml-auto">
                  {activePoolKeys}/{keyPool.length} chaves
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-400 truncate mt-0.5">
              {aiConfig?.masterModel || 'Configurar modelo'}
            </div>
            {activeProvider === 'nvidia' && isCloudflareProxy && (
              <div className="text-[10px] text-sky-300 flex items-center gap-1 mt-1">
                <ShieldCheck className="w-3 h-3" /> Proxy Cloudflare ativo
              </div>
            )}
          </button>

          <button
            onClick={() => onNavigate('/preview')}
            className="w-full px-3 py-2 rounded-xl bg-[#1a2030] hover:bg-[#232b40] border border-[#d4a853]/25 text-xs font-semibold text-[#f3d48b] flex items-center justify-center gap-1.5"
          >
            <Eye className="w-3.5 h-3.5" /> Protótipo Visual
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-4 md:p-7 overflow-y-auto">
        <div className="max-w-5xl mx-auto space-y-5">
          {banner && (
            <div
              className={`rounded-xl px-4 py-3 text-xs border flex items-center gap-2 ${
                banner.type === 'ok'
                  ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/70 border-rose-500/40 text-rose-200'
              }`}
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>{banner.text}</span>
            </div>
          )}

          {/* TAB 1: MESA AO VIVO */}
          {navSection === 'live' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Feed & Controls */}
              <div className="lg:col-span-8 rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#f3d48b]">
                      {activeCampaign?.title || 'Selecione uma Campanha'}
                    </h2>
                    {state?.campaign && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {(['session_zero', 'char_creation', 'active', 'paused'] as CampaignPhase[]).map((ph) => (
                          <button
                            key={ph}
                            onClick={() => handlePhaseChange(ph)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                              state.campaign.phase === ph
                                ? 'bg-[#d4a853]/20 border-[#d4a853] text-[#f3d48b]'
                                : 'bg-[#0b0d12] border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            {PHASE_LABELS[ph]}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const next = !(aiConfig?.showSuggestedActions ?? true);
                        const r = await fetch('/api/admin/config', {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ showSuggestedActions: next }),
                        });
                        if (r.ok) {
                          setAiConfig(await r.json());
                          showBanner(
                            next
                              ? 'Opções sugeridas ativadas para todos os celulares.'
                              : 'Opções sugeridas desativadas — mesa em modo livre (apenas texto/voz).'
                          );
                        }
                      }}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition ${
                        (aiConfig?.showSuggestedActions ?? true)
                          ? 'bg-[#1c1810] border-[#d4a853]/40 text-[#f3d48b]'
                          : 'bg-[#0b0d12] border-slate-700 text-slate-400'
                      }`}
                      title="Ativar ou desativar botões de ações sugeridas nos celulares"
                    >
                      {(aiConfig?.showSuggestedActions ?? true) ? '💡 Opções: ON' : '💡 Opções: OFF'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const next = !voice.enabled;
                        voice.setEnabled(next);
                        if (!next) voice.stop();
                      }}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition ${
                        voice.enabled
                          ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#0b0d12] border-slate-700 text-slate-400'
                      }`}
                      title="Narrar falas do Mestre em voz alta neste PC"
                    >
                      {voice.enabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                      {voice.enabled ? 'Voz na Mesa: ON' : 'Voz na Mesa: OFF'}
                    </button>

                    {voice.isSpeaking && (
                      <button
                        type="button"
                        onClick={voice.stop}
                        className="px-3 py-2 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Square className="w-3 h-3 fill-current" /> Parar Voz
                      </button>
                    )}

                    <button
                      onClick={() =>
                        triggerGM('Avance a cena com iniciativa narrativa, criando um acontecimento ou gancho.')
                      }
                      disabled={!selectedId}
                      className="px-4 py-2 rounded-xl bg-[#d4a853] hover:bg-[#e2b964] disabled:opacity-50 text-[#0b0d12] font-bold text-xs flex items-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" /> Chamar Mestre Agora
                    </button>
                  </div>
                </div>

                <div className="h-[460px] overflow-y-auto pr-1">
                  <NarrativeFeed events={state?.events || []} gmTyping={gmTyping} />
                </div>

                {/* Turn / Round Status Strip */}
                {state?.combat?.active ? (
                  <div className="rounded-xl bg-rose-950/30 border border-rose-500/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-rose-200 font-semibold">
                      ⚔️ Combate · Rodada {state.combat.round} · Vez de:{' '}
                      <strong>
                        {state.combat.initiativeOrder[state.combat.currentTurnIndex]?.name || '—'}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={advanceCombatTurn}
                      className="px-3 py-1 rounded-lg bg-[#d4a853] text-[#0b0d12] font-bold text-[11px]"
                    >
                      Avançar Turno
                    </button>
                  </div>
                ) : state?.explorationRound ? (
                  <div className="rounded-xl bg-[#0b0d12] border border-slate-800 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-300">
                      🧭 Exploração · Rodada {state.explorationRound.roundNumber} · Ações:{' '}
                      <strong className="text-[#f3d48b]">
                        {state.explorationRound.actedPlayerIds.length}/
                        {state.explorationRound.totalOnlinePlayers}
                      </strong>
                    </span>
                    {state.explorationRound.actedPlayerIds.length > 0 && (
                      <button
                        type="button"
                        onClick={resolveRound}
                        className="px-3 py-1 rounded-lg bg-[#d4a853]/20 border border-[#d4a853]/50 text-[#f3d48b] font-semibold text-[11px]"
                      >
                        Resolver Rodada Agora
                      </button>
                    )}
                  </div>
                ) : null}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!manualText.trim()) return;
                    sendManualNarration(manualText);
                    setManualText('');
                  }}
                  className="flex gap-2 pt-3 border-t border-slate-800"
                >
                  <input
                    type="text"
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                    placeholder="Narração manual de emergência (caso queira intervir sem IA)..."
                    className="flex-1 bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white outline-none focus:border-[#d4a853]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" /> Narrar
                  </button>
                </form>
              </div>

              {/* Right Info Column: QR + Players */}
              <div className="lg:col-span-4 space-y-5">
                {qrInfo && (
                  <div className="rounded-2xl bg-[#131722] border border-[#d4a853]/30 p-5 text-center space-y-3">
                    <div className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#d4a853]">
                      <QrCode className="w-4 h-4" /> Conectar Celulares
                    </div>
                    <img
                      src={qrInfo.qrDataUrl}
                      alt="QR Code da Sala"
                      className="w-40 h-40 mx-auto rounded-xl border-2 border-[#d4a853]/50 bg-white p-1"
                    />
                    <div className="font-display text-2xl font-bold tracking-[0.28em] text-[#f3d48b]">
                      {qrInfo.roomCode}
                    </div>
                    <p className="text-[11px] text-slate-400 break-all">{qrInfo.joinUrl}</p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(qrInfo.joinUrl);
                        setCopiedUrl(true);
                        setTimeout(() => setCopiedUrl(false), 2000);
                      }}
                      className="w-full py-2 rounded-xl bg-[#0b0d12] hover:bg-[#1c2233] border border-slate-700 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5"
                    >
                      {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl ? 'Link Copiado!' : 'Copiar Link Wi-Fi'}
                    </button>
                    <a
                      href={`/play/${qrInfo.roomCode}`}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full py-2 rounded-xl bg-[#d4a853]/15 hover:bg-[#d4a853]/25 border border-[#d4a853]/40 text-xs font-semibold text-[#f3d48b] flex items-center justify-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" /> Abrir Sala no Navegador
                    </a>
                  </div>
                )}

                <div className="rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-3">
                  <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-300">
                    <span className="flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-[#d4a853]" /> Jogadores ({state?.players.length || 0}/4)
                    </span>
                    <button onClick={loadAll} className="text-slate-400 hover:text-white" title="Atualizar">
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {(!state?.players || state.players.length === 0) && (
                    <p className="text-xs text-slate-500">Nenhum jogador conectado ainda.</p>
                  )}
                  <div className="space-y-2">
                    {state?.players.map((p) => {
                      const char = state.characters.find((c) => c.playerId === p.id);
                      return (
                        <div
                          key={p.id}
                          className="rounded-xl bg-[#0b0d12] border border-slate-800 px-3 py-2.5 flex items-center justify-between text-xs"
                        >
                          <div>
                            <div className="font-semibold text-white flex items-center gap-2">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  p.online ? 'bg-emerald-400' : 'bg-slate-600'
                                }`}
                              />
                              {p.name}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {char ? `${char.name} · ${char.hpCurrent}/${char.hpMax} HP` : 'Criando ficha...'}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: CAMPANHAS */}
          {navSection === 'campaigns' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Existing Campaigns */}
              <div className="lg:col-span-5 rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-3">
                <h2 className="text-xs font-bold uppercase tracking-wider text-[#d4a853]">
                  Salas Criadas ({campaigns.length})
                </h2>
                <div className="space-y-2.5">
                  {campaigns.map((c) => {
                    const isSelected = c.id === selectedId;
                    return (
                      <div
                        key={c.id}
                        className={`rounded-xl p-3.5 border space-y-2.5 ${
                          isSelected
                            ? 'bg-[#192030] border-[#d4a853]/60'
                            : 'bg-[#0b0d12] border-slate-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-white">
                              <span className="text-[#f3d48b] font-mono mr-1.5">[{c.roomCode}]</span>
                              {c.title}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {c.theme} · {PHASE_LABELS[c.phase]}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              setSelectedId(c.id);
                              setNavSection('live');
                            }}
                            className="flex-1 py-1.5 rounded-lg bg-[#d4a853] text-[#0b0d12] text-xs font-bold"
                          >
                            Abrir Mesa
                          </button>
                          <a
                            href={`/play/${c.roomCode}`}
                            target="_blank"
                            rel="noreferrer"
                            className="px-3 py-1.5 rounded-lg bg-[#1c2233] hover:bg-[#252d42] border border-[#d4a853]/40 text-xs font-semibold text-[#f3d48b] flex items-center gap-1"
                          >
                            <Play className="w-3 h-3" /> Entrar na Sala
                          </a>
                          <a
                            href={`/api/admin/campaigns/${c.id}/backup`}
                            className="px-3 py-1.5 rounded-lg bg-[#1c2233] border border-slate-700 text-xs text-slate-200 flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" /> Backup
                          </a>
                          <button
                            type="button"
                            onClick={async () => {
                              if (
                                !window.confirm(
                                  `Excluir permanentemente a campanha "[${c.roomCode}] ${c.title}"? Essa ação não pode ser desfeita.`
                                )
                              ) {
                                return;
                              }
                              const res = await fetch(`/api/admin/campaigns/${c.id}`, {
                                method: 'DELETE',
                              });
                              if (res.ok) {
                                const remaining = campaigns.filter((item) => item.id !== c.id);
                                setCampaigns(remaining);
                                if (selectedId === c.id) {
                                  setSelectedId(remaining[0]?.id || '');
                                }
                                showBanner(`Campanha "[${c.roomCode}] ${c.title}" excluída.`);
                              }
                            }}
                            title="Excluir campanha"
                            className="px-2.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/30 text-xs text-rose-300 flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Create New Campaign */}
              <div className="lg:col-span-7 rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-[#f3d48b]">Criar Nova Campanha</h2>
                    <p className="text-xs text-slate-400">
                      Descreva uma ideia ou peça para a IA surpreender o grupo.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={generatingPremise}
                      onClick={() => handleGeneratePremise('develop')}
                      className="px-3 py-1.5 rounded-lg bg-[#1c2233] hover:bg-[#252d42] border border-[#d4a853]/40 text-[#f3d48b] text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {generatingPremise ? 'Gerando...' : 'Desenvolver c/ IA'}
                    </button>
                    <button
                      type="button"
                      disabled={generatingPremise}
                      onClick={() => handleGeneratePremise('surprise')}
                      className="px-3 py-1.5 rounded-lg bg-[#1c2233] hover:bg-[#252d42] border border-purple-500/40 text-purple-200 text-xs font-semibold"
                    >
                      🎲 Surpresa Completa
                    </button>
                  </div>
                </div>

                <form onSubmit={handleCreateCampaign} className="space-y-3">
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">Título da Campanha</label>
                    <input
                      type="text"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Ex: As Sombras de Valenmoor (ou deixe a IA criar)"
                      className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none focus:border-[#d4a853]"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">Temática / Gênero</label>
                      <input
                        type="text"
                        value={newTheme}
                        onChange={(e) => setNewTheme(e.target.value)}
                        className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">Tom Narrativo</label>
                      <input
                        type="text"
                        value={newTone}
                        onChange={(e) => setNewTone(e.target.value)}
                        className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">Ideia Base (opcional)</label>
                    <textarea
                      rows={2}
                      value={newBaseIdea}
                      onChange={(e) => setNewBaseIdea(e.target.value)}
                      placeholder="Ex: Investigadores em uma cidade portuária onde o nevoeiro apaga memórias..."
                      className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none resize-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">
                      Resumo Público (visível aos jogadores na criação de ficha, sem spoilers)
                    </label>
                    <textarea
                      rows={3}
                      value={newBriefing}
                      onChange={(e) => setNewBriefing(e.target.value)}
                      placeholder="O que os jogadores sabem antes da sessão começar..."
                      className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none resize-none"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                    <div className="flex-1">
                      <label className="text-[11px] text-slate-400 block mb-1">Limites de Conteúdo (opcional)</label>
                      <input
                        type="text"
                        value={newLimits}
                        onChange={(e) => setNewLimits(e.target.value)}
                        placeholder="Ex: Sem gore extremo"
                        className="w-full bg-[#0b0d12] border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-xl bg-[#d4a853] hover:bg-[#e2b964] text-[#0b0d12] font-bold text-xs flex items-center justify-center gap-1.5 shrink-0"
                    >
                      <Plus className="w-4 h-4" /> Criar Sala
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* TAB 3: RAIO-X DO MESTRE */}
          {navSection === 'xray' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {!xray ? (
                <div className="lg:col-span-12 rounded-2xl bg-[#131722] border border-slate-800 p-8 text-center text-xs text-slate-400">
                  Selecione uma campanha para inspecionar os segredos do Mestre.
                </div>
              ) : (
                <>
                  <div className="lg:col-span-6 space-y-4">
                    <div className="rounded-2xl bg-[#131722] border border-purple-500/30 p-5 space-y-3">
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-purple-300">
                        <EyeOff className="w-4 h-4" /> Iniciativa Narrativa Secreta
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        <strong className="text-white">Bíblia do Mundo:</strong>{' '}
                        {xray.worldBible || 'Ainda em preparação...'}
                      </p>
                      <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3.5">
                        <div className="text-xs font-semibold text-rose-300 mb-1.5">Ameaças Ocultas</div>
                        <ul className="list-disc list-inside text-xs text-slate-300 space-y-1">
                          {xray.narrativePlan.hiddenThreats.map((t, i) => (
                            <li key={i}>{t}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3.5">
                        <div className="text-xs font-semibold text-amber-300 mb-1.5">Mentiras de NPCs</div>
                        <ul className="list-disc list-inside text-xs text-slate-300 space-y-1">
                          {xray.narrativePlan.npcLies.map((t, i) => (
                            <li key={i}>{t}</li>
                          ))}
                        </ul>
                      </div>
                      {xray.narrativePlan.approachingDanger && (
                        <div className="rounded-xl bg-rose-950/30 border border-rose-500/30 p-3.5 text-xs space-y-2">
                          <div className="flex items-center justify-between font-bold text-rose-200">
                            <span className="flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5" /> Relógio: {xray.narrativePlan.approachingDanger.title}
                            </span>
                            <span>
                              {xray.narrativePlan.approachingDanger.progress}/
                              {xray.narrativePlan.approachingDanger.maxProgress}
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-[#0b0d12] overflow-hidden">
                            <div
                              className="h-full bg-rose-500"
                              style={{
                                width: `${Math.min(
                                  100,
                                  (xray.narrativePlan.approachingDanger.progress /
                                    Math.max(1, xray.narrativePlan.approachingDanger.maxProgress)) *
                                    100
                                )}%`,
                              }}
                            />
                          </div>
                          <p className="text-slate-300">{xray.narrativePlan.approachingDanger.description}</p>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="lg:col-span-6 rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-3">
                    <div className="text-xs font-bold uppercase tracking-wider text-[#d4a853]">
                      Memória Estruturada de NPCs ({xray.npcs.length})
                    </div>
                    <div className="space-y-3">
                      {xray.npcs.map((npc) => (
                        <div
                          key={npc.id}
                          className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3.5 text-xs space-y-1.5"
                        >
                          <div className="font-bold text-[#f3d48b]">
                            {npc.name} · <span className="text-slate-400 font-normal">{npc.role}</span>
                          </div>
                          <p className="text-slate-300">
                            <strong className="text-slate-200">Sabe:</strong> {npc.knows.join('; ') || '-'}
                          </p>
                          <p className="text-slate-300">
                            <strong className="text-slate-200">Quer:</strong> {npc.wants.join('; ') || '-'}
                          </p>
                          <p className="text-purple-300">
                            <strong>Agenda Oculta:</strong> {npc.hiddenAgenda || '-'}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 4: CONFIGURAÇÕES (3 SUB-ABAS LIMPAS) */}
          {navSection === 'settings' && (
            <div className="space-y-5">
              {/* Sub-tabs */}
              <div className="inline-flex flex-wrap bg-[#131722] border border-slate-800 rounded-xl p-1 gap-1">
                {[
                  { id: 'ia' as SettingsSubTab, label: 'Inteligência Artificial', icon: Cpu },
                  { id: 'images' as SettingsSubTab, label: 'Imagens & Retratos', icon: ImageIcon },
                  { id: 'voice' as SettingsSubTab, label: 'Voz (Narração)', icon: Volume2 },
                  { id: 'logs' as SettingsSubTab, label: 'Consumo & Logs', icon: Activity },
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = settingsTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setSettingsTab(tab.id)}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                        active ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {/* SUB-TAB 4.1: INTELIGÊNCIA ARTIFICIAL */}
              {settingsTab === 'ia' && (
                <div className="space-y-5">
                  {/* Provider Selector Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {PROVIDER_META.map((p) => {
                      const active = activeProvider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleQuickProviderSwitch(p.id)}
                          className={`rounded-xl p-3 border text-left transition ${
                            active
                              ? 'bg-[#d4a853]/15 border-[#d4a853] text-white'
                              : 'bg-[#131722] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-white'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold">{p.label}</span>
                            {active && <span className="w-2 h-2 rounded-full bg-[#d4a853]" />}
                          </div>
                          <div className="text-[10px] opacity-80 mt-0.5">{p.subtitle}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Contextual Form for ONLY the Selected Provider */}
                  <form
                    onSubmit={handleSaveConfig}
                    className="rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-4"
                  >
                    {/* Header + Status Badges */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                      <div>
                        <h3 className="text-sm font-bold text-[#f3d48b]">
                          Configuração — {PROVIDER_META.find((p) => p.id === activeProvider)?.label}
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          A memória estruturada da campanha é preservada ao trocar de provedor.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeProvider === 'nvidia' && (
                          <>
                            <span
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                isCloudflareProxy
                                  ? 'bg-sky-950/50 border-sky-500/40 text-sky-300'
                                  : 'bg-slate-900 border-slate-700 text-slate-300'
                              }`}
                            >
                              {isCloudflareProxy ? 'Proxy Cloudflare Ativo' : 'Endpoint Direto NVIDIA'}
                            </span>
                            <button
                              type="button"
                              disabled={loadingModels}
                              onClick={async () => {
                                setLoadingModels(true);
                                try {
                                  const r = await fetch('/api/admin/nvidia/models');
                                  const d = await r.json();
                                  if (d.ok && Array.isArray(d.models)) {
                                    setNvidiaModels(d.models);
                                    showBanner(`${d.models.length} modelos NVIDIA NIM carregados!`);
                                  } else {
                                    showBanner(d.error || 'Adicione uma chave NIM ao pool primeiro.', 'err');
                                  }
                                } finally {
                                  setLoadingModels(false);
                                }
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#0b0d12] border border-emerald-500/40 text-[11px] text-emerald-300 hover:text-white flex items-center gap-1"
                            >
                              <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                              Atualizar Modelos NIM
                            </button>
                          </>
                        )}
                        {activeProvider === 'gemini' && (
                          <button
                            type="button"
                            disabled={loadingModels}
                            onClick={async () => {
                              setLoadingModels(true);
                              try {
                                const r = await fetch('/api/admin/gemini/models');
                                const d = await r.json();
                                if (d.ok && Array.isArray(d.models)) {
                                  setGeminiModels(d.models);
                                  showBanner(`${d.models.length} modelos Gemini carregados!`);
                                } else {
                                  showBanner(d.error || 'Não foi possível listar modelos Gemini.', 'err');
                                }
                              } finally {
                                setLoadingModels(false);
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#0b0d12] border border-slate-700 text-[11px] text-slate-300 hover:text-white flex items-center gap-1"
                          >
                            <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                            Listar Modelos Gemini
                          </button>
                        )}
                      </div>
                    </div>

                    {activeProvider === 'mock' ? (
                      <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-4 text-xs text-slate-300">
                        Modo <strong>Mock Offline</strong> ativo. Ideal para testar a interface sem gastar API, mas as respostas são simuladas. Selecione NVIDIA NIM, Claude ou Gemini acima para jogar com IA real.
                      </div>
                    ) : (
                      <>
                        {/* Models (Filtered strictly to active provider) */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label className="text-[11px] text-slate-400 block mb-1">
                              Modelo Mestre (Narrativa)
                            </label>
                            <select
                              value={masterModel}
                              onChange={(e) => setMasterModel(e.target.value)}
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white mb-1.5"
                            >
                              {activeProvider === 'nvidia' && (
                                <>
                                  <option value="nvidia/nemotron-3.5-super-vl-120b-a12b">
                                    nvidia/nemotron-3.5-super-vl-120b-a12b (Mestre 120B Ativo)
                                  </option>
                                  <option value="nvidia/nemotron-3-ultra-550b-a55b">
                                    nvidia/nemotron-3-ultra-550b-a55b (Ultra 550B)
                                  </option>
                                  <option value="qwen/qwen4-35b-a3b">qwen/qwen4-35b-a3b (Rápido & Regras)</option>
                                  <option value="nvidia/nemotron-3.5-lightning-30b-a3b">
                                    nvidia/nemotron-3.5-lightning-30b-a3b (Ultra-Rápido)
                                  </option>
                                  {nvidiaModels.map((id) => (
                                    <option key={id} value={id}>
                                      {id}
                                    </option>
                                  ))}
                                </>
                              )}
                              {activeProvider === 'anthropic' && (
                                <>
                                  <option value="claude-sonnet-4-5-20250929">claude-sonnet-4-5 (Recomendado)</option>
                                  <option value="claude-3-7-sonnet-latest">claude-3-7-sonnet-latest</option>
                                  <option value="claude-3-5-sonnet-latest">claude-3-5-sonnet-latest</option>
                                  <option value="claude-opus-4-1-20250805">claude-opus-4-1 (Máxima Criatividade)</option>
                                  <option value="claude-3-5-haiku-latest">claude-3-5-haiku-latest</option>
                                </>
                              )}
                              {activeProvider === 'gemini' && (
                                <>
                                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Recomendado)</option>
                                  <option value="gemini-3.5-flash">gemini-3.5-flash</option>
                                  <option value="gemini-3.5-pro">gemini-3.5-pro</option>
                                  <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                                  {geminiModels.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.id}
                                    </option>
                                  ))}
                                </>
                              )}
                              {activeProvider === 'openai' && (
                                <>
                                  <option value="gpt-4o">gpt-4o</option>
                                  <option value="gpt-4o-mini">gpt-4o-mini</option>
                                  <option value="o3-mini">o3-mini</option>
                                </>
                              )}
                            </select>
                            <input
                              type="text"
                              value={masterModel}
                              onChange={(e) => setMasterModel(e.target.value)}
                              placeholder="Ou digite um ID de modelo customizado"
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-1.5 text-[11px] text-slate-300"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] text-slate-400 block mb-1">
                              Modelo Rápido (Resumos & Sugestões)
                            </label>
                            <select
                              value={fastModel}
                              onChange={(e) => setFastModel(e.target.value)}
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white mb-1.5"
                            >
                              {activeProvider === 'nvidia' && (
                                <>
                                  <option value="nvidia/nemotron-3.5-lightning-30b-a3b">
                                    nvidia/nemotron-3.5-lightning-30b-a3b (NIM Rápido)
                                  </option>
                                  <option value="qwen/qwen4-35b-a3b">qwen/qwen4-35b-a3b</option>
                                  <option value="nvidia/nemotron-3.5-super-vl-120b-a12b">
                                    nvidia/nemotron-3.5-super-vl-120b-a12b
                                  </option>
                                </>
                              )}
                              {activeProvider === 'anthropic' && (
                                <>
                                  <option value="claude-3-5-haiku-latest">claude-3-5-haiku-latest</option>
                                  <option value="claude-sonnet-4-5-20250929">claude-sonnet-4-5</option>
                                </>
                              )}
                              {activeProvider === 'gemini' && (
                                <>
                                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                                  <option value="gemini-3.5-flash">gemini-3.5-flash</option>
                                </>
                              )}
                              {activeProvider === 'openai' && (
                                <>
                                  <option value="gpt-4o-mini">gpt-4o-mini</option>
                                  <option value="gpt-4o">gpt-4o</option>
                                </>
                              )}
                            </select>
                            <input
                              type="text"
                              value={fastModel}
                              onChange={(e) => setFastModel(e.target.value)}
                              placeholder="Ou digite um ID de modelo customizado"
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-1.5 text-[11px] text-slate-300"
                            />
                          </div>
                        </div>

                        {/* Provider-specific credential / proxy field */}
                        {activeProvider === 'nvidia' && (
                          <div>
                            <label className="text-[11px] text-slate-400 block mb-1">
                              Base URL / Proxy Cloudflare (aplicada a todas as chaves do pool)
                            </label>
                            <input
                              type="text"
                              value={nvidiaBaseUrl}
                              onChange={(e) => setNvidiaBaseUrl(e.target.value)}
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                            />
                          </div>
                        )}

                        {activeProvider === 'anthropic' && (
                          <div>
                            <label className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
                              <span>Anthropic (Claude) API Key</span>
                              {aiConfig?.hasAnthropicKey && (
                                <span className="text-[10px] font-semibold text-emerald-400">
                                  ✓ Salva ({aiConfig.anthropicKeyMask})
                                </span>
                              )}
                            </label>
                            <input
                              type="password"
                              value={anthropicKey}
                              onChange={(e) => setAnthropicKey(e.target.value)}
                              placeholder={
                                aiConfig?.hasAnthropicKey ? 'Chave salva — digite apenas para trocar' : 'sk-ant-...'
                              }
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                            />
                          </div>
                        )}

                        {activeProvider === 'gemini' && (
                          <div>
                            <label className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
                              <span>Google Gemini API Key</span>
                              {aiConfig?.hasGeminiKey && (
                                <span className="text-[10px] font-semibold text-emerald-400">
                                  ✓ Salva ({aiConfig.geminiKeyMask})
                                </span>
                              )}
                            </label>
                            <input
                              type="password"
                              value={geminiKey}
                              onChange={(e) => setGeminiKey(e.target.value)}
                              placeholder={
                                aiConfig?.hasGeminiKey ? 'Chave salva — digite apenas para trocar' : 'AIza...'
                              }
                              className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                            />
                          </div>
                        )}

                        {activeProvider === 'openai' && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
                                <span>OpenAI API Key</span>
                                {aiConfig?.hasOpenAIKey && (
                                  <span className="text-[10px] font-semibold text-emerald-400">
                                    ✓ Salva ({aiConfig.openAIKeyMask})
                                  </span>
                                )}
                              </label>
                              <input
                                type="password"
                                value={openaiKey}
                                onChange={(e) => setOpenaiKey(e.target.value)}
                                placeholder={
                                  aiConfig?.hasOpenAIKey ? 'Chave salva — digite apenas para trocar' : 'sk-...'
                                }
                                className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] text-slate-400 block mb-1">
                                Base URL (OpenAI ou Ollama local)
                              </label>
                              <input
                                type="text"
                                value={openaiBaseUrl}
                                onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                                className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                              />
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {/* Actions */}
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <button
                        type="submit"
                        className="px-4 py-2 rounded-xl bg-[#d4a853] hover:bg-[#e2b964] text-[#0b0d12] font-bold text-xs"
                      >
                        Salvar Configurações
                      </button>
                      <button
                        type="button"
                        disabled={testingAI}
                        onClick={async () => {
                          setTestingAI(true);
                          try {
                            const r = await fetch('/api/admin/test-ai', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: '{}',
                            });
                            setAiTestResult(await r.json());
                            loadAll();
                          } finally {
                            setTestingAI(false);
                          }
                        }}
                        className="px-4 py-2 rounded-xl bg-[#1c2233] hover:bg-[#252d42] border border-[#d4a853]/40 text-[#f3d48b] font-bold text-xs"
                      >
                        {testingAI ? 'Testando...' : '🔌 Testar Conexão'}
                      </button>
                    </div>

                    {aiTestResult && (
                      <div
                        className={`rounded-xl p-3 text-xs border ${
                          aiTestResult.ok
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                            : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
                        }`}
                      >
                        {aiTestResult.ok ? (
                          <>
                            <strong>Conectado!</strong> {aiTestResult.provider?.toUpperCase()} ({aiTestResult.model}) ·{' '}
                            {aiTestResult.latencyMs}ms · Resposta: &ldquo;{aiTestResult.reply}&rdquo;
                          </>
                        ) : (
                          <>
                            <strong>Falha:</strong> {aiTestResult.error}
                          </>
                        )}
                      </div>
                    )}
                  </form>

                  {/* NVIDIA NIM Rotation Pool (only shown when NVIDIA is selected) */}
                  {activeProvider === 'nvidia' && (
                    <div className="rounded-2xl bg-[#131722] border border-emerald-500/30 p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                            Pool de Rotação NVIDIA NIM ({activePoolKeys} ativas / {keyPool.length} total)
                          </h3>
                          <p className="text-[11px] text-slate-400">
                            Round-robin automático com cooldown em 429 e failover imediato entre chaves.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowAddKeys((v) => !v)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" /> {showAddKeys ? 'Fechar' : 'Adicionar Chaves'}
                        </button>
                      </div>

                      {showAddKeys && (
                        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-start bg-[#0b0d12] p-3 rounded-xl border border-slate-800">
                          <textarea
                            rows={2}
                            value={newPoolKeys}
                            onChange={(e) => setNewPoolKeys(e.target.value)}
                            placeholder="Cole chaves NVIDIA NIM (nvapi-...) separadas por linha ou vírgula..."
                            className="flex-1 bg-[#131722] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-emerald-400"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              if (!newPoolKeys.trim()) return;
                              const r = await fetch('/api/admin/key-pool', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ provider: 'nvidia', keys: newPoolKeys }),
                              });
                              if (r.ok) {
                                const d = await r.json();
                                setKeyPool(d.pool || []);
                                setNewPoolKeys('');
                                setShowAddKeys(false);
                                showBanner(`${d.addedCount} chave(s) NVIDIA NIM adicionada(s) ao pool!`);
                              }
                            }}
                            className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shrink-0"
                          >
                            Salvar no Pool
                          </button>
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {keyPool.map((item) => {
                          const inCooldown =
                            item.cooldownUntil && new Date(item.cooldownUntil).getTime() > Date.now();
                          return (
                            <div
                              key={item.id}
                              className="rounded-xl bg-[#0b0d12] border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    !item.active
                                      ? 'bg-slate-600'
                                      : inCooldown
                                      ? 'bg-amber-400 animate-pulse'
                                      : 'bg-emerald-400'
                                  }`}
                                />
                                <div className="min-w-0">
                                  <div className="font-semibold text-white truncate">{item.label}</div>
                                  <div className="text-[11px] text-slate-400 font-mono">
                                    {item.keyMask} · Req: {item.totalRequests} · Err: {item.totalErrors}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await fetch(`/api/admin/key-pool/${item.id}`, {
                                      method: 'PATCH',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({ active: !item.active }),
                                    });
                                    if (r.ok) setKeyPool((await r.json()).pool || []);
                                  }}
                                  className="px-2 py-1 rounded bg-[#1c2233] hover:bg-[#252d42] text-[11px] text-slate-300"
                                >
                                  {item.active ? 'Pausar' : 'Ativar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await fetch(`/api/admin/key-pool/${item.id}`, {
                                      method: 'DELETE',
                                    });
                                    if (r.ok) setKeyPool((await r.json()).pool || []);
                                  }}
                                  className="px-2 py-1 rounded bg-rose-950/60 hover:bg-rose-900/60 text-[11px] text-rose-300"
                                >
                                  Remover
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SUB-TAB 4.2: IMAGENS */}
              {settingsTab === 'images' && (
                <div className="rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-5">
                  <div>
                    <h3 className="text-sm font-bold text-[#f3d48b]">Gerador de Cenas & Retratos</h3>
                    <p className="text-xs text-slate-400">
                      Escolha como as ilustrações de personagens e cenas são geradas durante a campanha.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'pollinations',
                          title: 'Pollinations.ai',
                          desc: 'Nuvem grátis, zero configuração',
                        },
                        {
                          id: 'comfyui',
                          title: 'ComfyUI Local',
                          desc: 'Sua GPU RTX 3060 (porta 8188)',
                        },
                        {
                          id: 'off',
                          title: 'Desligado',
                          desc: 'Sem geração automática de imagens',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        onClick={() => setImageProvider(opt.id)}
                        className={`rounded-xl p-3.5 border text-left transition ${
                          imageProvider === opt.id
                            ? 'bg-[#d4a853]/15 border-[#d4a853] text-white'
                            : 'bg-[#0b0d12] border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-xs font-bold">{opt.title}</div>
                        <div className="text-[11px] opacity-80 mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>

                  {imageProvider === 'comfyui' && (
                    <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-300">Conexão ComfyUI Local</span>
                        <button
                          type="button"
                          onClick={async () => {
                            const r = await fetch('/api/admin/comfyui/status');
                            setComfyStatus(await r.json());
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[#1c2233] border border-slate-700 text-[11px] text-slate-200"
                        >
                          Testar ComfyUI
                        </button>
                      </div>
                      {comfyStatus && (
                        <div className="text-xs">
                          Status:{' '}
                          <strong className={comfyStatus.online ? 'text-emerald-400' : 'text-rose-400'}>
                            {comfyStatus.online
                              ? `ONLINE (${comfyStatus.checkpoints.length} checkpoints)`
                              : 'OFFLINE (verifique porta 8188)'}
                          </strong>
                        </div>
                      )}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-slate-400 block mb-1">URL do ComfyUI</label>
                          <input
                            type="text"
                            value={comfyuiUrl}
                            onChange={(e) => setComfyuiUrl(e.target.value)}
                            className="w-full bg-[#131722] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-400 block mb-1">Checkpoint</label>
                          <input
                            type="text"
                            value={comfyuiCheckpoint}
                            onChange={(e) => setComfyuiCheckpoint(e.target.value)}
                            placeholder="Opcional (ex: dreamshaper_8.safetensors)"
                            className="w-full bg-[#131722] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleSaveConfig()}
                      className="px-4 py-2 rounded-xl bg-[#d4a853] hover:bg-[#e2b964] text-[#0b0d12] font-bold text-xs"
                    >
                      Salvar Config. de Imagem
                    </button>
                    <button
                      type="button"
                      disabled={testingImg}
                      onClick={async () => {
                        setTestingImg(true);
                        try {
                          const r = await fetch('/api/admin/test-image', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ kind: 'scene' }),
                          });
                          const d = await r.json();
                          setTestImgUrl(d.url || null);
                        } finally {
                          setTestingImg(false);
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-[#1c2233] border border-[#d4a853]/40 text-xs font-semibold text-[#f3d48b]"
                    >
                      {testingImg ? 'Gerando imagem...' : 'Gerar Imagem de Teste'}
                    </button>
                  </div>

                  {testImgUrl && (
                    <img
                      src={testImgUrl}
                      alt="Prévia de teste"
                      className="max-h-52 rounded-xl border border-[#d4a853]/40"
                    />
                  )}
                </div>
              )}

              {/* SUB-TAB 4.3: VOZ (NARRAÇÃO) */}
              {settingsTab === 'voice' && (
                <div className="rounded-2xl bg-[#131722] border border-slate-800 p-5 space-y-5">
                  <div>
                    <h3 className="text-sm font-bold text-[#f3d48b]">Narração por Voz do Mestre</h3>
                    <p className="text-xs text-slate-400">
                      Escolha uma voz expressiva de narrador de audiolivros/mistério para conduzir a mesa.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {(
                      [
                        {
                          id: 'gemini',
                          title: 'Gemini Narrador',
                          desc: 'Atuação teatral · Mistério & Livros (Recomendado)',
                        },
                        {
                          id: 'edge',
                          title: 'Edge TTS Neural',
                          desc: 'Vozes grátis · Fallback automático',
                        },
                        {
                          id: 'browser',
                          title: 'Navegador (Offline)',
                          desc: 'Usa a voz local do dispositivo',
                        },
                        {
                          id: 'off',
                          title: 'Desligado',
                          desc: 'Apenas texto sem narração em áudio',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        onClick={() => {
                          setVoiceProvider(opt.id);
                          if (opt.id === 'gemini' && !['Charon', 'Orus', 'Fenrir', 'Enceladus', 'Aoede'].includes(voiceName)) {
                            setVoiceName('Charon');
                          } else if (opt.id === 'edge' && ['Charon', 'Orus', 'Fenrir', 'Enceladus', 'Aoede'].includes(voiceName)) {
                            setVoiceName('en-US-AndrewMultilingualNeural');
                          }
                        }}
                        className={`rounded-xl p-3.5 border text-left transition ${
                          voiceProvider === opt.id
                            ? 'bg-[#d4a853]/15 border-[#d4a853] text-white'
                            : 'bg-[#0b0d12] border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-xs font-bold">{opt.title}</div>
                        <div className="text-[11px] opacity-80 mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>

                  {voiceProvider === 'gemini' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">
                          Voz do Narrador (Gemini Native TTS)
                        </label>
                        <select
                          value={voiceName}
                          onChange={(e) => setVoiceName(e.target.value)}
                          className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="Charon">Charon (Grave · Mistério & Fantasia Sombria)</option>
                          <option value="Orus">Orus (Madura · Contador de Livros & Crônicas)</option>
                          <option value="Fenrir">Fenrir (Dramática · Aventura Épica)</option>
                          <option value="Enceladus">Enceladus (Sussurrada · Suspense & Terror)</option>
                          <option value="Aoede">Aoede (Feminina · Contadora Expressiva)</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">Estilo de Atuação do Mestre</label>
                        <select
                          value={voiceStyle}
                          onChange={(e) => setVoiceStyle(e.target.value)}
                          className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="mystery">Mistério & Suspense (Grave, pausas dramáticas)</option>
                          <option value="audiobook">Audiolivro Clássico (Caloroso, cadenciado)</option>
                          <option value="epic">Aventura Épica (Intenso e cinematográfico)</option>
                          <option value="dark_whisper">Sussurro Sombrio (À luz de velas)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {voiceProvider === 'edge' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">Voz Neural (Edge TTS)</label>
                        <select
                          value={voiceName}
                          onChange={(e) => setVoiceName(e.target.value)}
                          className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="en-US-AndrewMultilingualNeural">Andrew Multilíngue (Mais Humana · Narrador)</option>
                          <option value="pt-BR-AntonioNeural">Antônio (Masculina · PT-BR Padrão)</option>
                          <option value="pt-BR-FranciscaNeural">Francisca (Feminina · PT-BR Expressiva)</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">Velocidade da Fala</label>
                        <select
                          value={voiceRate}
                          onChange={(e) => setVoiceRate(e.target.value)}
                          className="w-full bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="-10%">Mais Lenta (-10% · Dramática)</option>
                          <option value="+0%">Normal (+0%)</option>
                          <option value="+10%">Ágil (+10%)</option>
                          <option value="+20%">Rápida (+20%)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleSaveConfig()}
                      className="px-4 py-2 rounded-xl bg-[#d4a853] hover:bg-[#e2b964] text-[#0b0d12] font-bold text-xs"
                    >
                      Salvar Config. de Voz
                    </button>
                    <button
                      type="button"
                      disabled={voice.loadingAudio}
                      onClick={() =>
                        voice.isSpeaking
                          ? voice.stop()
                          : voice.speak(
                              'A névoa rasteja sob a porta de carvalho. Do outro lado, alguém respira devagar... E então, uma voz sussurra o nome de vocês no escuro. O que vocês fazem?',
                              'test-voice',
                              { voiceProvider, voiceName, voiceStyle, rate: voiceRate }
                            )
                      }
                      className="px-4 py-2 rounded-xl bg-[#1c2233] border border-[#d4a853]/40 text-xs font-semibold text-[#f3d48b] flex items-center gap-1.5"
                    >
                      {voice.isSpeaking ? (
                        <>
                          <Square className="w-3 h-3 fill-current" /> Parar Teste
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3.5 h-3.5" />
                          {voice.loadingAudio ? 'Gerando atuação...' : 'Testar Voz do Mestre'}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* SUB-TAB 4.4: LOGS & CONSUMO */}
              {settingsTab === 'logs' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-xl bg-[#131722] border border-slate-800 p-4">
                      <div className="text-[11px] text-slate-400">Chamadas Recentes</div>
                      <div className="text-xl font-bold text-white mt-1">{usageLogs.length}</div>
                    </div>
                    <div className="rounded-xl bg-[#131722] border border-slate-800 p-4">
                      <div className="text-[11px] text-slate-400">Tokens Totais</div>
                      <div className="text-xl font-bold text-[#f3d48b] mt-1">
                        {totalTokens.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#131722] border border-slate-800 p-4">
                      <div className="text-[11px] text-slate-400">Latência Média</div>
                      <div className="text-xl font-bold text-emerald-400 mt-1">{avgLatency}ms</div>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-[#131722] border border-slate-800 p-5">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-2">Provedor</th>
                            <th>Modelo</th>
                            <th>Tokens (In / Out)</th>
                            <th>Latência</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {usageLogs.map((log) => (
                            <tr key={log.id}>
                              <td className="py-2.5 font-semibold text-[#f3d48b] uppercase">{log.provider}</td>
                              <td className="text-slate-300 font-mono text-[11px]">{log.model}</td>
                              <td className="text-slate-300">
                                {log.inputTokens} / {log.outputTokens}
                              </td>
                              <td className="text-slate-400">{log.latencyMs}ms</td>
                              <td className={log.error ? 'text-rose-400' : 'text-emerald-400'}>
                                {log.error ? log.error.slice(0, 48) : 'OK'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
