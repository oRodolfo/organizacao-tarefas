import { useEffect, useState } from 'react';
import { LuCircleCheck, LuExternalLink, LuGithub, LuRefreshCw, LuTriangleAlert, LuUnplug } from 'react-icons/lu';
import { isValidTimeZone } from '../../shared/dates.ts';
import { api, invalidate, useQuery } from '../lib/api.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { useToast } from '../lib/toast.tsx';
import { formatDateTime } from '../lib/utils.ts';
import { Badge, Button, Card, ErrorState, Field, Input, LoadingList, Switch } from '../components/ui.tsx';
import type { SessionInfo } from '../components/shell.tsx';

interface Integration {
  mode: 'demo' | 'github';
  configured: boolean;
  missingConfig: string[];
  authenticated: boolean;
  installUrl: string | null;
  manageUrl: string | null;
  installations: { id: number; account: string; type: string; suspended: boolean; deleted: boolean }[];
  repositories: {
    id: number; fullName: string; private: boolean; htmlUrl: string | null; isDemo: boolean; enabled: boolean;
    syncStatus: 'never' | 'running' | 'ok' | 'error'; syncError: string | null; lastSyncedAt: string | null;
    account: string | null; removed: boolean; suspended: boolean; uninstalled: boolean; taskCount: number;
  }[];
  deliveries: { id: string; event: string; action: string | null; status: string; attempts: number; error: string | null; receivedAt: string }[];
}

const TIMEZONES = ['America/Sao_Paulo', 'America/Manaus', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Cuiaba', 'America/Rio_Branco', 'America/Noronha', 'America/New_York', 'Europe/Lisbon', 'UTC'];

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className={`flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? 'bg-success text-white' : 'bg-muted text-muted-foreground'}`} aria-hidden>
        {done ? <LuCircleCheck className="size-4" /> : n}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h3 className="text-sm font-semibold">{title} <span className="sr-only">{done ? '(concluído)' : '(pendente)'}</span></h3>
        {children}
      </div>
    </div>
  );
}

export function SettingsPage({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const { search } = useLocation();
  const settings = useQuery<{ timezone: string; today: string }>('/api/settings');
  const integ = useQuery<Integration>('/api/integration');
  const [tz, setTz] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (settings.data) setTz(settings.data.timezone);
  }, [settings.data?.timezone]);
  useEffect(() => {
    if (search.get('instalacao') === 'ok') {
      toast('success', 'Instalação da GitHub App registrada. Ative os repositórios que deseja acompanhar.');
      navigate('/configuracoes', { replace: true });
    }
  }, []);

  const act = async (key: string, fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(key);
    try {
      const r = await fn();
      toast('success', ok(r));
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(null);
      invalidate();
    }
  };

  const saveTz = () =>
    act('tz', () => api('/api/settings', { method: 'PATCH', body: { timezone: tz } }), (r) => `Fuso horário salvo. Hoje é ${r.today}.`);

  const i = integ.data;
  const isDemo = session.mode === 'demo';

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Configurações</h1>

      <Card className="flex flex-col gap-4 p-5">
        <h2 className="font-semibold">Fuso horário</h2>
        <p className="text-sm text-muted-foreground">Usado para decidir o que é “hoje” e o que são pendências.</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Fuso horário (IANA)" htmlFor="tz" className="flex-1" hint={settings.data ? `Hoje neste fuso: ${settings.data.today}` : undefined}>
            <Input id="tz" list="tz-list" value={tz} onChange={(e) => setTz(e.target.value)} aria-invalid={!!tz && !isValidTimeZone(tz)} />
            <datalist id="tz-list">
              {TIMEZONES.map((t) => <option key={t} value={t} />)}
            </datalist>
          </Field>
          <Button onClick={saveTz} loading={busy === 'tz'} disabled={!tz || !isValidTimeZone(tz) || tz === settings.data?.timezone}>Salvar</Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-5 p-5" data-testid="integration-card">
        <div className="flex items-center gap-2">
          <LuGithub className="size-5" aria-hidden />
          <h2 className="font-semibold">Integração com o GitHub</h2>
        </div>

        {integ.error && !i && <ErrorState message={integ.error.message} onRetry={integ.reload} />}
        {!i && integ.loading && <LoadingList rows={3} label="Carregando integração" />}

        {i && isDemo && (
          <div className="flex flex-col gap-3 rounded-lg border border-warning/50 bg-warning/10 p-4 text-sm" data-testid="demo-integration">
            <p><strong>Modo demonstração.</strong> Nenhuma conexão com o GitHub é feita. Os repositórios abaixo são exemplos fictícios.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" loading={busy === 'reset'} onClick={() => act('reset', () => api('/api/demo/reset', { method: 'POST' }), () => 'Dados de exemplo restaurados.')}>
                Restaurar dados de exemplo
              </Button>
            </div>
            <ul className="flex flex-col gap-1">
              {i.repositories.map((r) => (
                <li key={r.id} className="flex items-center gap-2"><Badge variant="outline">{r.fullName}</Badge> exemplo · {r.taskCount} tarefa(s)</li>
              ))}
            </ul>
          </div>
        )}

        {i && !isDemo && (
          <>
            {!i.configured && (
              <div role="alert" className="flex gap-3 rounded-lg border border-warning/60 bg-warning/10 p-4 text-sm">
                <LuTriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div>
                  <p className="font-medium">Configuração pendente no servidor</p>
                  <p className="text-muted-foreground">Defina no arquivo .env: {i.missingConfig.join(', ')}. Veja docs/github-app.md.</p>
                </div>
              </div>
            )}
            <Step n={1} title="Autenticação (quem é você)" done={i.authenticated}>
              <p className="text-sm text-muted-foreground">
                Login via GitHub App (OAuth). Isto só identifica você — não dá acesso aos repositórios.
              </p>
              {i.authenticated ? (
                <p className="text-sm">Conectado como <strong>{session.user?.login}</strong>.</p>
              ) : (
                <a href="/auth/github/login" className="w-fit"><Button disabled={!i.configured}><LuGithub aria-hidden /> Entrar com GitHub</Button></a>
              )}
            </Step>
            <Step n={2} title="Autorização de repositórios (instalação da App)" done={i.installations.some((x) => !x.deleted)}>
              <p className="text-sm text-muted-foreground">
                Instale a GitHub App e escolha quais repositórios ela pode ler. Depois, atualize o acesso.
              </p>
              <div className="flex flex-wrap gap-2">
                {i.installUrl ? (
                  <a href={i.installUrl}><Button variant="outline"><LuExternalLink aria-hidden /> Instalar ou ajustar a App</Button></a>
                ) : (
                  <Button variant="outline" disabled>Instalar a App (configuração pendente)</Button>
                )}
                <Button variant="outline" disabled={!i.authenticated} loading={busy === 'refresh'} onClick={() => act('refresh', () => api('/api/integration/refresh', { method: 'POST' }), (r) => `Acesso atualizado: ${r.installations} instalação(ões), ${r.repositories} repositório(s).`)}>
                  <LuRefreshCw aria-hidden /> Atualizar acesso
                </Button>
              </div>
              {i.installations.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {i.installations.map((x) => (
                    <li key={x.id}><Badge variant={x.deleted ? 'destructive' : x.suspended ? 'warning' : 'success'}>{x.account}{x.deleted ? ' · removida' : x.suspended ? ' · suspensa' : ''}</Badge></li>
                  ))}
                </ul>
              )}
            </Step>
            <Step n={3} title="Repositórios acompanhados" done={i.repositories.some((r) => r.enabled)}>
              {i.repositories.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum repositório autorizado ainda.</p>
              ) : (
                <ul className="flex flex-col divide-y rounded-lg border" data-testid="repo-list">
                  {i.repositories.map((r) => (
                    <li key={r.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{r.fullName} {r.private && <Badge variant="outline">privado</Badge>}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.removed || r.uninstalled ? 'Sem acesso (removido da instalação)' :
                            r.syncStatus === 'never' ? 'Nunca sincronizado' :
                            r.syncStatus === 'running' ? 'Sincronizando…' :
                            r.syncStatus === 'error' ? `Erro: ${r.syncError}` :
                            `Sincronizado ${formatDateTime(r.lastSyncedAt)}`} · {r.taskCount} tarefa(s)
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Switch
                          label={`Acompanhar ${r.fullName}`}
                          checked={r.enabled}
                          disabled={r.removed || r.uninstalled || busy !== null}
                          onChange={(v) => act(`repo-${r.id}`, () => api(`/api/integration/repositories/${r.id}`, { method: 'PUT', body: { enabled: v } }), () => (v ? `${r.fullName} ativado. Sincronize para importar as issues.` : `${r.fullName} desativado.`))}
                        />
                        <Button size="sm" variant="outline" disabled={!r.enabled || busy !== null} loading={busy === `sync-${r.id}`} onClick={() => act(`sync-${r.id}`, () => api('/api/integration/sync', { method: 'POST', body: { repositoryId: r.id } }), (res) => {
                          const x = res.results[0];
                          if (!x.ok) throw new Error(x.error);
                          return `${r.fullName}: ${x.created} nova(s), ${x.updated} atualizada(s), ${x.prsLinked} vínculo(s) de PR.`;
                        })}>
                          <LuRefreshCw aria-hidden /> Sincronizar
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Step>

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Entregas de webhook recentes</h3>
                <Button size="sm" variant="ghost" disabled={!i.authenticated} loading={busy === 'reprocess'} onClick={() => act('reprocess', () => api('/api/integration/reprocess', { method: 'POST' }), (r) => `Reprocessadas: ${r.processed}. Falhas: ${r.failed}.`)}>
                  Reprocessar pendentes
                </Button>
              </div>
              {i.deliveries.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhuma entrega recebida ainda.</p>
              ) : (
                <ul className="flex flex-col gap-1 text-xs">
                  {i.deliveries.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-2">
                      <Badge variant={d.status === 'processed' ? 'success' : d.status === 'failed' ? 'destructive' : 'outline'}>{d.status}</Badge>
                      <span>{d.event}{d.action ? `.${d.action}` : ''}</span>
                      <span className="text-muted-foreground">{formatDateTime(d.receivedAt)}</span>
                      {d.error && <span className="text-destructive">{d.error}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {i.authenticated && (
              <div className="flex flex-col gap-2 border-t pt-4">
                <h3 className="text-sm font-semibold">Desconectar</h3>
                <p className="text-sm text-muted-foreground">
                  Remove o token do GitHub desta plataforma e para de acompanhar os repositórios. As tarefas continuam aqui.
                  Para remover a App da sua conta, desinstale-a em {i.manageUrl ? <a className="text-primary hover:underline" href={i.manageUrl} target="_blank" rel="noreferrer noopener">configurações do GitHub</a> : 'configurações do GitHub'}.
                </p>
                <Button variant="destructive" className="w-fit" loading={busy === 'disconnect'} onClick={() => act('disconnect', () => api('/api/integration/disconnect', { method: 'POST' }), () => 'Integração desconectada.')}>
                  <LuUnplug aria-hidden /> Desconectar integração
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
