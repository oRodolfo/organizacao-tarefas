import type { ReactNode } from 'react';
import { LuCalendarDays, LuFlaskConical, LuListTodo, LuLogOut, LuMonitor, LuMoon, LuSettings, LuSquareKanban, LuSun } from 'react-icons/lu';
import { Link, navigate, useLocation } from '../lib/router.tsx';
import { api } from '../lib/api.ts';
import { getThemePref, setThemePref, type ThemePref } from '../lib/theme.ts';
import { cn } from '../lib/utils.ts';
import { Menu } from './ui.tsx';
import { useState } from 'react';

export interface SessionInfo {
  user: { id: string; login: string; name: string | null; avatarUrl: string | null; timezone: string; isDemo: boolean } | null;
  mode: 'demo' | 'github' | null;
  githubConfigured: boolean;
  missingConfig: string[];
  demoEnabled: boolean;
  githubLinked: boolean;
}

const NAV = [
  { href: '/', label: 'Hoje', icon: LuListTodo },
  { href: '/quadro', label: 'Quadro', icon: LuSquareKanban },
  { href: '/planejamento', label: 'Planejamento', icon: LuCalendarDays },
  { href: '/configuracoes', label: 'Configurações', icon: LuSettings },
];

function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const choose = (p: ThemePref) => {
    setThemePref(p);
    setPref(p);
  };
  const Icon = pref === 'dark' ? LuMoon : pref === 'light' ? LuSun : LuMonitor;
  return (
    <Menu
      label="Tema"
      testId="theme-menu"
      trigger={<Icon />}
      items={[
        { label: 'Claro', icon: <LuSun />, onSelect: () => choose('light') },
        { label: 'Escuro', icon: <LuMoon />, onSelect: () => choose('dark') },
        { label: 'Seguir o sistema', icon: <LuMonitor />, onSelect: () => choose('system') },
      ]}
    />
  );
}

export function Shell({ session, children }: { session: SessionInfo; children: ReactNode }) {
  const { pathname } = useLocation();
  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.dispatchEvent(new Event('planner:session-changed'));
    navigate('/entrar', { replace: true });
  };
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2">
        Pular para o conteúdo
      </a>
      {session.mode === 'demo' && (
        <div role="note" data-testid="demo-banner" className="flex items-center justify-center gap-2 bg-warning/25 px-4 py-1.5 text-center text-xs font-medium sm:text-sm">
          <LuFlaskConical className="size-4 shrink-0" aria-hidden />
          Modo demonstração — dados de exemplo, sem conexão com o GitHub.
        </div>
      )}
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-4 px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <img src="/favicon.svg" alt="" className="size-7" />
            <span className="max-sm:sr-only">Organização de Tarefas</span>
          </Link>
          <nav aria-label="Principal" className="ml-4 hidden gap-1 md:flex">
            {NAV.map((n) => {
              const active = n.href === '/' ? pathname === '/' : pathname.startsWith(n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn('flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground', active && 'bg-muted text-foreground')}
                >
                  <n.icon className="size-4" aria-hidden />
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            {session.user?.avatarUrl && <img src={session.user.avatarUrl} alt="" className="size-7 rounded-full" />}
            <span className="hidden text-sm text-muted-foreground lg:inline">{session.user?.isDemo ? 'Demonstração' : session.user?.login}</span>
            <button className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={logout} aria-label={session.mode === 'demo' ? 'Sair da demonstração' : 'Sair'} title="Sair">
              <LuLogOut className="size-4" />
            </button>
          </div>
        </div>
      </header>
      <main id="conteudo" className="mx-auto w-full max-w-7xl flex-1 px-4 pb-24 pt-6 md:pb-10">
        {children}
      </main>
      <nav aria-label="Principal (celular)" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t bg-background/95 backdrop-blur md:hidden">
        {NAV.map((n) => {
          const active = n.href === '/' ? pathname === '/' : pathname.startsWith(n.href);
          return (
            <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined} className={cn('flex flex-col items-center gap-0.5 py-2 text-[11px] text-muted-foreground', active && 'text-primary')}>
              <n.icon className="size-5" aria-hidden />
              {n.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
