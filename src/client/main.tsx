import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './lib/api.ts';
import { applyTheme } from './lib/theme.ts';
import { navigate, useLocation } from './lib/router.tsx';
import { ToastProvider } from './lib/toast.tsx';
import { Shell, type SessionInfo } from './components/shell.tsx';
import { ErrorState, LoadingList } from './components/ui.tsx';
import { TaskDetailDialog } from './components/task-dialogs.tsx';
import { TodayPage } from './pages/today.tsx';
import { BoardPage } from './pages/board.tsx';
import { PlannerPage } from './pages/planner.tsx';
import { SettingsPage } from './pages/settings.tsx';
import { LoginPage } from './pages/login.tsx';

applyTheme();

function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pathname, search } = useLocation();

  const loadSession = useCallback(async () => {
    try {
      setSession(await api<SessionInfo>('/api/session'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    loadSession();
    const onUnauth = () => loadSession();
    window.addEventListener('planner:unauthenticated', onUnauth);
    window.addEventListener('planner:session-changed', onUnauth);
    return () => {
      window.removeEventListener('planner:unauthenticated', onUnauth);
      window.removeEventListener('planner:session-changed', onUnauth);
    };
  }, [loadSession]);

  useEffect(() => {
    if (!session) return;
    if (!session.user && pathname !== '/entrar') navigate('/entrar', { replace: true });
    if (session.user && pathname === '/entrar') navigate('/', { replace: true });
  }, [session, pathname]);

  if (error && !session) {
    return (
      <main className="mx-auto max-w-md p-6">
        <ErrorState message={`Não foi possível carregar a aplicação: ${error}`} onRetry={loadSession} />
      </main>
    );
  }
  if (!session) return <main className="mx-auto max-w-md p-6"><LoadingList rows={3} /></main>;
  if (!session.user) return <LoginPage session={session} onSession={loadSession} />;

  let page;
  if (pathname.startsWith('/quadro')) page = <BoardPage />;
  else if (pathname.startsWith('/planejamento')) page = <PlannerPage />;
  else if (pathname.startsWith('/configuracoes')) page = <SettingsPage session={session} />;
  else page = <TodayPage />;

  return (
    <Shell session={session}>
      {page}
      <TaskDetailDialog taskId={search.get('tarefa')} />
    </Shell>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
