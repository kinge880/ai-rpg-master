import React, { useState } from 'react';
import { errorText } from '../lib/api';
import { getPlayerName, joinRoom } from '../lib/rooms';
import { useRouter } from '../lib/router';
import { Dialog, Notice } from '../lib/ui';

interface JoinFormProps {
  roomCode?: string;
  onJoined: (code: string) => void;
}

export const JoinForm: React.FC<JoinFormProps> = ({ roomCode, onJoined }) => {
  const [code, setCode] = useState(roomCode ?? '');
  const [name, setName] = useState(getPlayerName);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          onJoined(await joinRoom(code, name));
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {!roomCode && (
        <div>
          <label htmlFor="join-code" className="field-label">Código da sala</label>
          <input
            id="join-code"
            required
            maxLength={6}
            autoCapitalize="characters"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="A7K2"
            className="field text-center font-display text-3xl tracking-[0.3em] uppercase"
          />
        </div>
      )}
      <div>
        <label htmlFor="join-name" className="field-label">Seu nome</label>
        <input id="join-name" required maxLength={40} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} className="field" />
        <p className="field-hint">É como os outros jogadores veem você. O nome do personagem vem depois.</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <button type="submit" disabled={busy} className="btn btn-primary w-full">{busy ? 'Entrando…' : 'Entrar na mesa'}</button>
    </form>
  );
};

export const JoinDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { navigate } = useRouter();
  return (
    <Dialog title="Entrar em uma mesa" onClose={onClose}>
      <JoinForm onJoined={(code) => navigate(`/play/${code}`)} />
    </Dialog>
  );
};
