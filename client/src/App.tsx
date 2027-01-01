import React, { lazy, Suspense } from 'react';
import { RouterProvider, useRouter } from './lib/router';
import { ErrorBoundary, HostPinPrompt, NotFound } from './lib/ui';
import { HomePage } from './pages/HomePage';
import { AchievementToast } from './story/AchievementToast';
import { SiteLayout } from './story/SiteLayout';

// O celular de quem só joga não precisa baixar o painel do anfitrião nem o editor de histórias.
const AdminPanel = lazy(() => import('./pages/AdminPanel').then((m) => ({ default: m.AdminPanel })));
const ExplorePage = lazy(() => import('./pages/ExplorePage').then((m) => ({ default: m.ExplorePage })));
const GuidePage = lazy(() => import('./pages/GuidePage').then((m) => ({ default: m.GuidePage })));
const PlayerApp = lazy(() => import('./pages/PlayerApp').then((m) => ({ default: m.PlayerApp })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const StoryPage = lazy(() => import('./pages/StoryPage').then((m) => ({ default: m.StoryPage })));
const StudioPage = lazy(() => import('./pages/StudioPage').then((m) => ({ default: m.StudioPage })));
const TablesPage = lazy(() => import('./pages/TablesPage').then((m) => ({ default: m.TablesPage })));
const TvPage = lazy(() => import('./pages/TvPage').then((m) => ({ default: m.TvPage })));

/** Um endereço com "%" solto não pode derrubar a tela. */
const decode = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const Routes: React.FC = () => {
  const { path } = useRouter();
  const [section, param] = path.split('/').filter(Boolean).map(decode);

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
  return <SiteLayout><Suspense fallback={<div className="min-h-[60dvh]" />}>{page}</Suspense></SiteLayout>;
};

export const App: React.FC = () => (
  <ErrorBoundary>
    <RouterProvider>
      <Suspense fallback={<div className="min-h-dvh" />}><Routes /></Suspense>
      <HostPinPrompt />
      <AchievementToast />
    </RouterProvider>
  </ErrorBoundary>
);

export default App;
