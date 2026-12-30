import React, { useState } from 'react';
import { Dices, Eye, Monitor, Sparkles } from 'lucide-react';

interface JoinPageProps {
  initialRoomCode?: string;
  onJoined: (roomCode: string) => void;
  onNavigate: (path: string) => void;
}

export const JoinPage: React.FC<JoinPageProps> = ({ initialRoomCode = '', onJoined, onNavigate }) => {
  const [roomCode, setRoomCode] = useState(initialRoomCode.toUpperCase());
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomCode.trim() || !name.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const code = roomCode.trim().toUpperCase();
      const existingToken = localStorage.getItem(`rpg_token_${code}`) || undefined;
      const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), existingToken }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Não foi possível entrar na sala.');
        return;
      }
      localStorage.setItem(`rpg_token_${code}`, data.playerToken);
      localStorage.setItem(`rpg_campaign_${code}`, data.campaignId);
      onJoined(code);
    } catch {
      setError('Erro de conexão com o servidor local.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-5 bg-[radial-gradient(ellipse_at_top,#1b2236_0%,#0b0d12_70%)]">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-[#131722] border border-[#d4a853]/50 flex items-center justify-center shadow-xl shadow-amber-950/30">
            <Dices className="w-8 h-8 text-[#d4a853]" />
          </div>
          <h1 className="font-display text-3xl font-bold text-[#f3d48b] tracking-wide">
            AI RPG MASTER
          </h1>
          <p className="text-sm text-slate-400">
            Crônicas d20 Lite · Mesa Presencial Multiplayer
          </p>
        </div>

        <form
          onSubmit={handleJoin}
          className="rounded-2xl bg-[#131722]/90 border border-[#d4a853]/30 p-6 shadow-2xl space-y-4"
        >
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 block mb-1.5">
              Código da Sala
            </label>
            <input
              type="text"
              maxLength={6}
              required
              value={roomCode}
              onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
              placeholder="EX: A7K2"
              className="w-full bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-xl px-4 py-3 text-center font-display text-xl tracking-[0.25em] text-[#f3d48b] uppercase outline-none"
            />
          </div>

          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 block mb-1.5">
              Seu Nome (Jogador)
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Bruno"
              className="w-full bg-[#0b0d12] border border-slate-700 focus:border-[#d4a853] rounded-xl px-4 py-3 text-sm text-white outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-rose-950/60 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#d4a853] to-[#b8862d] text-[#0b0d12] font-bold text-sm flex items-center justify-center gap-2 shadow-lg active:scale-[0.99] transition disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" />
            {loading ? 'Conectando...' : 'Entrar na Aventura'}
          </button>
        </form>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/admin')}
            className="rounded-xl bg-[#131722] hover:bg-[#1c2233] border border-slate-800 py-3 px-3 text-xs font-medium text-slate-300 flex items-center justify-center gap-2 transition"
          >
            <Monitor className="w-4 h-4 text-[#d4a853]" />
            Painel do Anfitrião
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/preview')}
            className="rounded-xl bg-[#131722] hover:bg-[#1c2233] border border-[#d4a853]/30 py-3 px-3 text-xs font-medium text-[#f3d48b] flex items-center justify-center gap-2 transition"
          >
            <Eye className="w-4 h-4 text-[#d4a853]" />
            Protótipo Visual
          </button>
        </div>
      </div>
    </div>
  );
};
