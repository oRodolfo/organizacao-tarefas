import { useState } from 'react';
import { LuFlaskConical, LuGithub, LuTriangleAlert } from 'react-icons/lu';
import { api } from '../lib/api.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { useToast } from '../lib/toast.tsx';
import { Button, Card } from '../components/ui.tsx';
import type { SessionInfo } from '../components/shell.tsx';

const ERRORS: Record<string, string> = {
  state: 'A verificação de segurança do login falhou (state inválido ou expirado). Tente novamente.',
  github: 'Não foi possível concluir o login com o GitHub. Tente novamente.',
  nao_autorizado: 'Esta conta do GitHub não está autorizada a usar esta instalação da plataforma.',
};

export function LoginPage({ session, onSession }: { session: SessionInfo; onSession: () => void }) {
  const { search } = useLocation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const err = search.get('erro');
  const startDemo = async () => {
    setBusy(true);
    try {
      await api('/api/demo/start', { method: 'POST' });
      onSession();
      navigate('/', { replace: true });
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="flex w-full max-w-md flex-col gap-6 p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src="/favicon.svg" alt="" className="size-12" />
          <h1 className="text-xl font-semibold">Organização de Tarefas</h1>
          <p className="text-sm text-muted-foreground">Abra, veja o que fazer hoje e acompanhe a atividade do GitHub em cada tarefa.</p>
        </div>
        {err && (
          <p role="alert" className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <LuTriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {ERRORS[err] ?? 'Erro ao entrar.'}
          </p>
        )}
        <div className="flex flex-col gap-2">
          {session.githubConfigured ? (
            <a href="/auth/github/login">
              <Button className="w-full" size="lg"><LuGithub aria-hidden /> Entrar com GitHub</Button>
            </a>
          ) : (
            <>
              <Button className="w-full" size="lg" disabled><LuGithub aria-hidden /> Entrar com GitHub</Button>
              <p className="text-xs text-muted-foreground" data-testid="github-pending">
                Login com GitHub indisponível: configuração pendente no servidor ({session.missingConfig.join(', ')}). Veja docs/github-app.md.
              </p>
            </>
          )}
          {session.demoEnabled && (
            <Button variant="outline" size="lg" className="w-full" onClick={startDemo} loading={busy}>
              <LuFlaskConical aria-hidden /> Explorar o modo demonstração
            </Button>
          )}
          {session.demoEnabled && <p className="text-center text-xs text-muted-foreground">A demonstração usa dados de exemplo e não se conecta ao GitHub.</p>}
        </div>
      </Card>
    </main>
  );
}
