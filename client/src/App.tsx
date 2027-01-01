import React from 'react';
import { RouterProvider, useRouter } from './lib/router';
import { HostPinPrompt, NotFound } from './lib/ui';
import { AdminPanel } from './pages/AdminPanel';
import { ExplorePage } from './pages/ExplorePage';
import { GuidePage } from './pages/GuidePage';
import { HomePage } from './pages/HomePage';
import { PlayerApp } from './pages/PlayerApp';
import { ProfilePage } from './pages/ProfilePage';
import { StoryPage } from './pages/StoryPage';
import { StudioPage } from './pages/StudioPage';
import { TvPage } from './pages/TvPage';
import { TablesPage } from './pages/TablesPage';
import { AchievementToast } from './story/AchievementToast';
import { SiteLayout } from './story/SiteLayout';

const Routes: React.FC = () => {
  const { path } = useRouter();
  const [section, param] = path.split('/').filter(Boolean).map(decodeURIComponent);

  if (section === 'play' && param) return <PlayerApp key={param} roomCode={param} />;
  if (section === 'tv') return <TvPage key={param ?? 'codigo'} roomCode={param} />;
  if (section === 'admin') return <AdminPanel />;

  let page = section ? <NotFound title="Esta página não existe" text="O endereço pode ter mudado. As histórias continuam no mesmo lugar." /> : <HomePage />;
  if (section === 'explorar') page = <ExplorePage />;
  else if (section === 'historia' && param) page = <StoryPage key={param} id={param} />;
  else if (section === 'criar') page = <StudioPage key={param ?? 'nova'} storyId={param} />;
  else if (section === 'mesas') page = <TablesPage />;
  else if (section === 'perfil') page = <ProfilePage />;
  else if (section === 'como-jogar') page = <GuidePage />;
  return <SiteLayout>{page}</SiteLayout>;
};

export const App: React.FC = () => (
  <RouterProvider>
    <Routes />
    <HostPinPrompt />
    <AchievementToast />
  </RouterProvider>
);

export default App;
