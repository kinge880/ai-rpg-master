import React, { useEffect, useState } from 'react';
import { JoinPage } from './pages/JoinPage';
import { PlayerApp } from './pages/PlayerApp';
import { AdminPanel } from './pages/AdminPanel';
import { VisualPrototype } from './pages/VisualPrototype';

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = (nextPath: string) => {
    if (nextPath !== window.location.pathname) {
      window.history.pushState({}, '', nextPath);
      setPath(nextPath);
    }
  };

  if (path.startsWith('/admin')) {
    return <AdminPanel onNavigate={navigate} />;
  }

  if (path.startsWith('/preview')) {
    return <VisualPrototype onNavigate={navigate} />;
  }

  if (path.startsWith('/play/')) {
    const roomCode = path.replace('/play/', '').split('/')[0] || '';
    return <PlayerApp roomCode={roomCode} onNavigate={navigate} />;
  }

  return (
    <JoinPage
      onJoined={(code) => navigate(`/play/${code}`)}
      onNavigate={navigate}
    />
  );
}

export default App;
