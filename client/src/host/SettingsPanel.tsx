import React, { useEffect, useState } from 'react';
import type {
  AIConfigPublic,
  AIKeyPoolItemPublic,
  AIProviderName,
  AIUsageLog,
  ImageProviderName,
  LocalVoiceStatus,
  VoiceProviderName,
} from '@rpg/shared';
import { Activity, Cpu, Image as ImageIcon, Plus, RefreshCw, Sparkles, Square, Volume2 } from 'lucide-react';
import { AUTO_NARRATOR, AUTO_VOICE, NARRATORS } from '@rpg/shared';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';
import { hostFetch } from '../lib/api';

const VOICES: Record<'gemini' | 'edge', ReadonlyArray<readonly [string, string]>> = {
  gemini: [
    ['Charon', 'Charon, informativa'],
    ['Orus', 'Orus, firme'],
    ['Fenrir', 'Fenrir, empolgada'],
    ['Enceladus', 'Enceladus, sussurrada'],
    ['Algenib', 'Algenib, rouca'],
    ['Gacrux', 'Gacrux, madura'],
    ['Sulafat', 'Sulafat, calorosa'],
    ['Sadachbia', 'Sadachbia, animada'],
    ['Aoede', 'Aoede, leve'],
  ],
  edge: [
    ['pt-BR-AntonioNeural', 'Antônio, brasileiro'],
    ['pt-BR-FranciscaNeural', 'Francisca, brasileira'],
    ['pt-BR-ThalitaMultilingualNeural', 'Thalita, brasileira'],
    ['en-US-AndrewMultilingualNeural', 'Andrew, multilíngue (instável)'],
  ],
};

type SettingsSubTab = 'ia' | 'images' | 'voice' | 'logs';

const LOCAL_VOICE_HELP: Record<LocalVoiceStatus['state'], string> = {
  ausente: 'Ainda não instalada. Feche o servidor, abra INSTALAR_VOZ.bat na pasta do jogo e inicie o servidor de novo. Precisa de placa NVIDIA. Até lá, uma voz reserva narra as cenas.',
  desligada: 'Instalada, mas desligada. Ela liga quando você salvar esta opção.',
  carregando: 'Carregando na placa de vídeo. Pode levar um ou dois minutos.',
  pronta: 'Pronta para narrar.',
  falhou: 'Não conseguiu iniciar. Uma voz reserva narra as cenas.',
};

const PROVIDER_META: Array<{ id: AIProviderName; label: string; subtitle: string }> = [
  { id: 'nvidia', label: 'NVIDIA NIM', subtitle: 'Grátis, várias chaves' },
  { id: 'anthropic', label: 'Claude', subtitle: 'Da Anthropic' },
  { id: 'gemini', label: 'Gemini', subtitle: 'Do Google' },
  { id: 'openai', label: 'OpenAI', subtitle: 'GPT ou IA local' },
  { id: 'mock', label: 'Modo de teste', subtitle: 'Sem IA' },
];

interface SettingsPanelProps {
  onSaved: (config: AIConfigPublic) => void;
  showBanner: (text: string, type?: 'ok' | 'err') => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ onSaved, showBanner }) => {
  const [settingsTab, setSettingsTab] = useState<SettingsSubTab>('ia');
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

  const [aiConfig, setAiConfig] = useState<AIConfigPublic | null>(null);
  const [usageLogs, setUsageLogs] = useState<AIUsageLog[]>([]);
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
  const [voiceName, setVoiceName] = useState(AUTO_VOICE);
  const [voiceRate, setVoiceRate] = useState('+0%');
  const [voiceStyle, setVoiceStyle] = useState(AUTO_NARRATOR);


  const voice = useVoiceNarrator();
  const [localVoice, setLocalVoice] = useState<LocalVoiceStatus>();
  useEffect(() => {
    if (settingsTab !== 'voice' || voiceProvider !== 'local') return;
    let active = true;
    const check = () =>
      hostFetch('/api/admin/voz-local')
        .then((r) => r.json())
        .then((s: LocalVoiceStatus) => active && setLocalVoice(s))
        .catch(() => {});
    void check();
    const timer = setInterval(check, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [settingsTab, voiceProvider]);
  const testing = voice.speakingId === 'test-voice';

  const loadAll = async () => {
    const [cfgRes, logsRes, poolRes] = await Promise.all([
      hostFetch('/api/admin/config'),
      hostFetch('/api/admin/usage'),
      hostFetch('/api/admin/key-pool?provider=nvidia'),
    ]);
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
    setVoiceName(cfg.voiceName || AUTO_VOICE);
    setVoiceRate(cfg.voiceRate || '+0%');
    setVoiceStyle(cfg.voiceStyle || AUTO_NARRATOR);

    setUsageLogs(await logsRes.json());
    setKeyPool(await poolRes.json());
  };

  useEffect(() => {
    void loadAll().catch(() => showBanner('Não foi possível carregar as configurações.', 'err'));
  }, []);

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
    const res = await hostFetch('/api/admin/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultProvider: provider,
        masterModel: chosen.master,
        fastModel: chosen.fast,
      }),
    });
    if (!res.ok) {
      const failure = (await res.json().catch(() => ({}))) as { error?: string };
      showBanner(failure.error || 'Não foi possível salvar. Tente de novo.', 'err');
      return;
    }
    const updated = (await res.json()) as AIConfigPublic;
    setAiConfig(updated);
    onSaved(updated);
    setMasterModel(updated.masterModel);
    setFastModel(updated.fastModel);
    setAiTestResult(null);
    showBanner(provider === 'mock' ? 'Modo de teste ligado.' : `${PROVIDER_META.find((p) => p.id === provider)?.label} agora é o Mestre. Confira a chave e teste a conexão.`);
  };

  const handleSaveConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const res = await hostFetch('/api/admin/config', {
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
    if (!res.ok) {
      const failure = (await res.json().catch(() => ({}))) as { error?: string };
      showBanner(failure.error || 'Não foi possível salvar. Tente de novo.', 'err');
      return;
    }
    const updated = (await res.json()) as AIConfigPublic;
    setAiConfig(updated);
    onSaved(updated);
    setOpenaiKey('');
    setGeminiKey('');
    setAnthropicKey('');
    showBanner('Configurações salvas.');
  };

  const activeProvider: AIProviderName = aiConfig?.defaultProvider || 'nvidia';
  const activePoolKeys = keyPool.filter((k) => k.active).length;
  const isCloudflareProxy =
    Boolean(nvidiaBaseUrl) && !nvidiaBaseUrl.includes('integrate.api.nvidia.com');
  // Usage KPIs
  const totalTokens = usageLogs.reduce((acc, l) => acc + l.inputTokens + l.outputTokens, 0);
  const avgLatency =
    usageLogs.length > 0
      ? Math.round(usageLogs.reduce((acc, l) => acc + l.latencyMs, 0) / usageLogs.length)
      : 0;

  return (
            <div className="space-y-5">
              {/* Sub-tabs */}
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-panel p-1 sm:inline-flex">
                {[
                  { id: 'ia' as SettingsSubTab, label: 'Mestre', icon: Cpu },
                  { id: 'images' as SettingsSubTab, label: 'Imagens', icon: ImageIcon },
                  { id: 'voice' as SettingsSubTab, label: 'Voz', icon: Volume2 },
                  { id: 'logs' as SettingsSubTab, label: 'Consumo', icon: Activity },
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = settingsTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setSettingsTab(tab.id)}
                      type="button"
                      aria-pressed={active}
                      className={`min-h-11 px-3.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-1.5 transition ${
                        active ? 'bg-lamp text-night' : 'text-slate-300 hover:text-white'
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
                              ? 'bg-lamp/15 border-lamp text-white'
                              : 'bg-panel border-line text-slate-200 hover:border-slate-500 hover:text-white'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-sm font-bold">{p.label}</span>
                            {active && <span className="w-2 h-2 rounded-full bg-lamp" />}
                          </div>
                          <div className="text-sm opacity-80 mt-0.5">{p.subtitle}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Contextual Form for ONLY the Selected Provider */}
                  <form
                    onSubmit={handleSaveConfig}
                    className="rounded-2xl bg-panel border border-line p-5 space-y-4"
                  >
                    {/* Header + Status Badges */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line">
                      <div>
                        <h3 className="text-xl">
                          {PROVIDER_META.find((p) => p.id === activeProvider)?.label}
                        </h3>
                        <p className="text-sm text-slate-400">
                          Trocar de IA não apaga nada das suas mesas.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeProvider === 'nvidia' && (
                          <>
                            <span
                              className={`px-2.5 py-1 rounded-full text-sm font-semibold border ${
                                isCloudflareProxy
                                  ? 'bg-sky-950/50 border-sky-500/40 text-sky-300'
                                  : 'bg-slate-900 border-line text-slate-300'
                              }`}
                            >
                              {isCloudflareProxy ? 'Por um proxy' : 'Direto na NVIDIA'}
                            </span>
                            <button
                              type="button"
                              disabled={loadingModels}
                              onClick={async () => {
                                setLoadingModels(true);
                                try {
                                  const r = await hostFetch('/api/admin/nvidia/models');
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
                              className="btn btn-quiet px-3"
                            >
                              <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                              Buscar mais modelos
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
                                const r = await hostFetch('/api/admin/gemini/models');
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
                            className="btn btn-quiet px-3"
                          >
                            <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                            Buscar mais modelos
                          </button>
                        )}
                      </div>
                    </div>

                    {activeProvider === 'mock' ? (
                      <div className="rounded-xl bg-night border border-line p-4 text-sm text-slate-300">
                        O Mestre repete respostas prontas. Serve para conhecer as telas sem gastar nada. Para jogar de verdade, escolha uma das IAs acima e informe a sua chave.
                      </div>
                    ) : (
                      <>
                        {/* Models (Filtered strictly to active provider) */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label className="text-sm text-slate-400 block mb-1">
                              Modelo que narra
                            </label>
                            <select
                              aria-label="Modelo que narra"
                              value={masterModel}
                              onChange={(e) => setMasterModel(e.target.value)}
                              className="field mb-1.5"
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
                              aria-label="Modelo que narra"
                              value={masterModel}
                              onChange={(e) => setMasterModel(e.target.value)}
                              placeholder="Ou digite um ID de modelo customizado"
                              className="field"
                            />
                          </div>

                          <div>
                            <label className="text-sm text-slate-400 block mb-1">
                              Modelo rápido, para resumos e sugestões
                            </label>
                            <select
                              aria-label="Modelo rápido"
                              value={fastModel}
                              onChange={(e) => setFastModel(e.target.value)}
                              className="field mb-1.5"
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
                              aria-label="Modelo rápido"
                              value={fastModel}
                              onChange={(e) => setFastModel(e.target.value)}
                              placeholder="Ou digite um ID de modelo customizado"
                              className="field"
                            />
                          </div>
                        </div>

                        {/* Provider-specific credential / proxy field */}
                        {activeProvider === 'nvidia' && (
                          <div>
                            <label className="text-sm text-slate-400 block mb-1">
                              Endereço da API (ou do seu proxy), para todas as chaves
                            </label>
                            <input
                              type="text"
                              aria-label="Endereço da API da NVIDIA"
                              value={nvidiaBaseUrl}
                              onChange={(e) => setNvidiaBaseUrl(e.target.value)}
                              className="field font-mono"
                            />
                          </div>
                        )}

                        {activeProvider === 'anthropic' && (
                          <div>
                            <label className="text-sm text-slate-400 flex items-center justify-between mb-1">
                              <span>Chave da Anthropic</span>
                              {aiConfig?.hasAnthropicKey && (
                                <span className="text-sm font-semibold text-emerald-400">
                                  ✓ Salva ({aiConfig.anthropicKeyMask})
                                </span>
                              )}
                            </label>
                            <input
                              type="password"
                              aria-label="Chave da Anthropic"
                              value={anthropicKey}
                              onChange={(e) => setAnthropicKey(e.target.value)}
                              placeholder={
                                aiConfig?.hasAnthropicKey ? 'Chave salva — digite apenas para trocar' : 'sk-ant-...'
                              }
                              className="field"
                            />
                          </div>
                        )}

                        {activeProvider === 'gemini' && (
                          <div>
                            <label className="text-sm text-slate-400 flex items-center justify-between mb-1">
                              <span>Chave do Gemini</span>
                              {aiConfig?.hasGeminiKey && (
                                <span className="text-sm font-semibold text-emerald-400">
                                  ✓ Salva ({aiConfig.geminiKeyMask})
                                </span>
                              )}
                            </label>
                            <input
                              type="password"
                              aria-label="Chave do Gemini"
                              value={geminiKey}
                              onChange={(e) => setGeminiKey(e.target.value)}
                              placeholder={
                                aiConfig?.hasGeminiKey ? 'Chave salva — digite apenas para trocar' : 'AIza...'
                              }
                              className="field"
                            />
                          </div>
                        )}

                        {activeProvider === 'openai' && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="text-sm text-slate-400 flex items-center justify-between mb-1">
                                <span>Chave da OpenAI</span>
                                {aiConfig?.hasOpenAIKey && (
                                  <span className="text-sm font-semibold text-emerald-400">
                                    ✓ Salva ({aiConfig.openAIKeyMask})
                                  </span>
                                )}
                              </label>
                              <input
                                type="password"
                                aria-label="Chave da OpenAI"
                              value={openaiKey}
                                onChange={(e) => setOpenaiKey(e.target.value)}
                                placeholder={
                                  aiConfig?.hasOpenAIKey ? 'Chave salva — digite apenas para trocar' : 'sk-...'
                                }
                                className="field"
                              />
                            </div>
                            <div>
                              <label className="text-sm text-slate-400 block mb-1">
                                Endereço da API (OpenAI ou Ollama local)
                              </label>
                              <input
                                type="text"
                                aria-label="Endereço da API"
                              value={openaiBaseUrl}
                                onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                                className="field font-mono"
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
                        className="btn btn-primary"
                      >
                        Salvar
                      </button>
                      <button
                        type="button"
                        disabled={testingAI}
                        onClick={async () => {
                          setTestingAI(true);
                          try {
                            const r = await hostFetch('/api/admin/test-ai', {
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
                        className="btn btn-quiet"
                      >
                        {testingAI ? 'Testando…' : 'Testar conexão'}
                      </button>
                    </div>

                    {aiTestResult && (
                      <div
                        className={`rounded-xl p-3 text-sm border ${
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
                    <div className="rounded-2xl bg-panel border border-line p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xl">
                            Chaves da NVIDIA ({activePoolKeys} de {keyPool.length} em uso)
                          </h3>
                          <p className="text-sm text-slate-400">
                            O jogo alterna entre elas e pula a que atingir o limite.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowAddKeys((v) => !v)}
                          className="btn btn-quiet"
                        >
                          <Plus className="w-3.5 h-3.5" /> {showAddKeys ? 'Fechar' : 'Adicionar chaves'}
                        </button>
                      </div>

                      {showAddKeys && (
                        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-start bg-night p-3 rounded-xl border border-line">
                          <textarea
                            rows={2}
                            value={newPoolKeys}
                            onChange={(e) => setNewPoolKeys(e.target.value)}
                            placeholder="Cole as chaves (nvapi-...), uma por linha"
                            className="field"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              if (!newPoolKeys.trim()) return;
                              const r = await hostFetch('/api/admin/key-pool', {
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
                            className="btn btn-primary shrink-0"
                          >
                            Salvar chaves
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
                              className="rounded-xl bg-night border border-line px-3.5 py-2.5 flex items-center justify-between gap-2 text-sm"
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
                                  <div className="text-sm text-slate-400 font-mono">
                                    {item.keyMask} {item.totalRequests} pedidos, {item.totalErrors} erros
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await hostFetch(`/api/admin/key-pool/${item.id}`, {
                                      method: 'PATCH',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({ active: !item.active }),
                                    });
                                    if (r.ok) setKeyPool((await r.json()).pool || []);
                                  }}
                                  className="btn btn-ghost px-3"
                                >
                                  {item.active ? 'Pausar' : 'Ativar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await hostFetch(`/api/admin/key-pool/${item.id}`, {
                                      method: 'DELETE',
                                    });
                                    if (r.ok) setKeyPool((await r.json()).pool || []);
                                  }}
                                  className="btn btn-danger px-3"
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
                <div className="rounded-2xl bg-panel border border-line p-5 space-y-5">
                  <div>
                    <h3 className="text-xl">Cenas e retratos</h3>
                    <p className="text-sm text-slate-400">
                      Escolha como as ilustrações de personagens e cenas são geradas durante a campanha.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'pollinations',
                          title: 'Pollinations.ai',
                          desc: 'Na nuvem, grátis, sem configurar nada',
                        },
                        {
                          id: 'comfyui',
                          title: 'ComfyUI',
                          desc: 'Na sua placa de vídeo (porta 8188)',
                        },
                        {
                          id: 'off',
                          title: 'Desligado',
                          desc: 'Só os desenhos das capas',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        onClick={() => setImageProvider(opt.id)}
                        className={`rounded-xl p-3.5 border text-left transition ${
                          imageProvider === opt.id
                            ? 'bg-lamp/15 border-lamp text-white'
                            : 'bg-night border-line text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        <div className="text-sm font-bold">{opt.title}</div>
                        <div className="text-sm opacity-80 mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>

                  {imageProvider === 'comfyui' && (
                    <div className="rounded-xl bg-night border border-line p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-slate-300">Conexão ComfyUI Local</span>
                        <button
                          type="button"
                          onClick={async () => {
                            const r = await hostFetch('/api/admin/comfyui/status');
                            setComfyStatus(await r.json());
                          }}
                          className="btn btn-quiet px-3"
                        >
                          Testar ComfyUI
                        </button>
                      </div>
                      {comfyStatus && (
                        <div className="text-sm">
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
                          <label className="text-sm text-slate-400 block mb-1">URL do ComfyUI</label>
                          <input
                            type="text"
                            aria-label="Endereço do ComfyUI"
                              value={comfyuiUrl}
                            onChange={(e) => setComfyuiUrl(e.target.value)}
                            className="field"
                          />
                        </div>
                        <div>
                          <label className="text-sm text-slate-400 block mb-1">Checkpoint</label>
                          <input
                            type="text"
                            aria-label="Modelo do ComfyUI"
                              value={comfyuiCheckpoint}
                            onChange={(e) => setComfyuiCheckpoint(e.target.value)}
                            placeholder="Opcional (ex: dreamshaper_8.safetensors)"
                            className="field"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleSaveConfig()}
                      className="btn btn-primary"
                    >
                      Salvar
                    </button>
                    <button
                      type="button"
                      disabled={testingImg}
                      onClick={async () => {
                        setTestingImg(true);
                        try {
                          const r = await hostFetch('/api/admin/test-image', {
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
                      className="btn btn-quiet"
                    >
                      {testingImg ? 'Gerando imagem…' : 'Gerar imagem de teste'}
                    </button>
                  </div>

                  {testImgUrl && (
                    <img
                      src={testImgUrl}
                      alt="Prévia de teste"
                      className="max-h-52 rounded-xl border border-lamp/40"
                    />
                  )}
                </div>
              )}

              {/* SUB-TAB 4.3: VOZ (NARRAÇÃO) */}
              {settingsTab === 'voice' && (
                <div className="rounded-2xl bg-panel border border-line p-5 space-y-5">
                  <div>
                    <h3 className="text-xl">Voz do Mestre</h3>
                    <p className="text-sm text-slate-400">
                      Quem narra as suas histórias. Uma voz só, a do mestre, conta a cena inteira.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'local',
                          title: 'Voz deste PC',
                          desc: 'O Cronista das Sombras, grave e tenso. Grátis, usa a placa de vídeo',
                        },
                        {
                          id: 'gemini',
                          title: 'Gemini Narrador',
                          desc: 'Voz expressiva. Usa sua chave do Gemini',
                        },
                        {
                          id: 'edge',
                          title: 'Voz da Microsoft',
                          desc: 'Grátis e mais simples. Entra sozinho se as outras falharem',
                        },
                        {
                          id: 'browser',
                          title: 'Voz do navegador',
                          desc: 'A voz que cada aparelho já tem',
                        },
                        {
                          id: 'off',
                          title: 'Desligado',
                          desc: 'Só texto',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        onClick={() => {
                          setVoiceProvider(opt.id);
                          setVoiceName(AUTO_VOICE);
                        }}
                        className={`rounded-xl p-3.5 border text-left transition ${
                          voiceProvider === opt.id
                            ? 'bg-lamp/15 border-lamp text-white'
                            : 'bg-night border-line text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        <div className="text-sm font-bold">{opt.title}</div>
                        <div className="text-sm opacity-80 mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>

                  {voiceProvider === 'local' && localVoice && (
                    <p role="status" className="rounded-xl border border-line bg-night p-3.5 text-sm text-slate-300">
                      {LOCAL_VOICE_HELP[localVoice.state]}
                      {localVoice.state === 'falhou' && localVoice.detail && (
                        <span className="mt-1 block text-slate-400">{localVoice.detail}</span>
                      )}
                    </p>
                  )}

                  {(voiceProvider === 'gemini' || voiceProvider === 'edge') && (
                    <>
                      <fieldset>
                        <legend className="mb-2 text-sm text-slate-400">Narrador</legend>
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {[{ id: AUTO_NARRATOR, label: 'Automático', description: 'Escolhe o narrador que combina com o tema de cada história' }, ...NARRATORS].map((n) => (
                            <button
                              key={n.id}
                              type="button"
                              aria-pressed={voiceStyle === n.id}
                              onClick={() => {
                                setVoiceStyle(n.id);
                                setVoiceName(AUTO_VOICE);
                              }}
                              className="rounded-xl border border-line bg-night p-3.5 text-left text-slate-300 hover:border-slate-500 aria-pressed:border-lamp aria-pressed:bg-lamp/15 aria-pressed:text-white"
                            >
                              <span className="block text-sm font-bold">{n.label}</span>
                              <span className="mt-0.5 block text-sm opacity-80">{n.description}</span>
                            </button>
                          ))}
                        </div>
                      </fieldset>
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="text-sm text-slate-400">
                          Voz
                          <select value={voiceName} onChange={(e) => setVoiceName(e.target.value)} className="field mt-1">
                            <option value={AUTO_VOICE}>A voz do narrador escolhido</option>
                            {VOICES[voiceProvider].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                          </select>
                        </label>
                        {voiceProvider === 'edge' && (
                          <label className="text-sm text-slate-400">
                            Velocidade
                            <select value={voiceRate} onChange={(e) => setVoiceRate(e.target.value)} className="field mt-1">
                              <option value="-10%">Mais lenta</option>
                              <option value="+0%">Normal</option>
                              <option value="+10%">Ágil</option>
                              <option value="+20%">Rápida</option>
                            </select>
                          </label>
                        )}
                      </div>
                    </>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleSaveConfig()}
                      className="btn btn-primary"
                    >
                      Salvar
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        testing
                          ? voice.stop()
                          : voice.speak(
                              {
                                id: 'test-voice',
                                content:
                                  'A névoa rasteja sob a porta de carvalho. Do outro lado, alguém respira devagar...\nO velho Aldric recua e implora que ninguém abra.\nO trinco gira sozinho. O que vocês fazem?',
                              },
                              { voiceProvider, voiceName, voiceStyle, rate: voiceRate }
                            )
                      }
                      className="btn btn-quiet"
                    >
                      {testing ? <><Square className="w-3 h-3 fill-current" /> {voice.status === 'loading' ? 'Preparando a voz' : 'Parar'}</> : <><Volume2 className="w-3.5 h-3.5" /> Ouvir este narrador</>}
                    </button>
                  </div>
                </div>
              )}

              {/* SUB-TAB 4.4: LOGS & CONSUMO */}
              {settingsTab === 'logs' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-2 sm:gap-3 max-sm:[&>div]:p-3">
                    <div className="rounded-xl bg-panel border border-line p-4">
                      <div className="text-sm text-slate-400">Pedidos recentes</div>
                      <div className="text-xl font-bold text-white mt-1">{usageLogs.length}</div>
                    </div>
                    <div className="rounded-xl bg-panel border border-line p-4">
                      <div className="text-sm text-slate-400">Tokens</div>
                      <div className="text-xl font-bold text-lamp-soft mt-1">
                        {totalTokens.toLocaleString('pt-BR')}
                      </div>
                    </div>
                    <div className="rounded-xl bg-panel border border-line p-4">
                      <div className="text-sm text-slate-400">Tempo médio</div>
                      <div className="text-xl font-bold text-emerald-400 mt-1">{avgLatency}ms</div>
                    </div>
                  </div>

                  {usageLogs.length === 0 ? (
                    <p className="text-sm text-slate-400">Nenhum pedido à IA ainda. Eles aparecem aqui assim que alguém jogar.</p>
                  ) : (
                  <div className="rounded-2xl bg-panel border border-line p-5">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm whitespace-nowrap [&_td]:pr-5 [&_th]:pr-5">
                        <thead className="text-slate-400 border-b border-line">
                          <tr>
                            <th className="py-2">IA</th>
                            <th>Modelo</th>
                            <th>Tokens</th>
                            <th>Tempo</th>
                            <th>Resultado</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {usageLogs.map((log) => (
                            <tr key={log.id}>
                              <td className="py-2.5 font-semibold text-lamp-soft uppercase">{log.provider}</td>
                              <td className="text-slate-300 font-mono text-sm">{log.model}</td>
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
                  )}
                </div>
              )}
            </div>
  );
};
