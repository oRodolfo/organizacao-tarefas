// Integração ponta a ponta do servidor com Postgres real e um GitHub FALSO local.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub } from '../helpers/fake-github.ts';
import { Client, createTestDatabase, sendWebhook, startTestApp, waitFor } from '../helpers/env.ts';

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

describe('integração GitHub (GitHub falso)', () => {
  let gh: FakeGitHub;
  let dbUrl: string;
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let c: Client;

  const tasks = async () => (await c.json('GET', '/api/tasks')).data.tasks as any[];
  const taskByIssue = async (repo: string, n: number) =>
    (await tasks()).find((t) => t.repository?.fullName === repo && t.issue?.number === n);
  const detail = async (id: string) => (await c.json('GET', `/api/tasks/${id}`)).data.task;
  const deliveryStatus = async (id: string) =>
    (await app.deps.pool.query<{ status: string }>('select status from planner.webhook_deliveries where delivery_id = $1', [id])).rows[0]?.status;
  const processed = (id: string) => waitFor(async () => {
    const s = await deliveryStatus(id);
    return s === 'processed' || s === 'ignored' || s === 'failed' ? s : null;
  });
  const repoPayload = (full: string, id: number, inst = 7) => ({
    repository: { id, full_name: full, name: full.split('/')[1], private: false, html_url: `https://github.com/${full}` },
    installation: { id: inst },
  });

  before(async () => {
    gh = await new FakeGitHub().start();
    gh.repos.push(
      {
        id: 101, owner: 'acme', name: 'api', installationId: 7, closingRefs: {}, pulls: [],
        issues: [
          { number: 1, title: 'Login com GitHub', body: 'Implementar OAuth', state: 'open', updated_at: iso(60) },
          { number: 2, title: 'Paginação', body: null, state: 'open', updated_at: iso(50) },
          { number: 3, title: 'Antiga já fechada', body: '', state: 'closed', updated_at: iso(40) },
          { number: 4, title: 'Na verdade é um PR', body: '', state: 'open', updated_at: iso(30), pull_request: {} },
          { number: 5, title: 'Cache de respostas', body: '', state: 'open', updated_at: iso(20) },
        ],
      },
      {
        id: 102, owner: 'acme', name: 'web', installationId: 7, closingRefs: {}, pulls: [],
        issues: [{ number: 1, title: 'Tela inicial (web#1)', body: '', state: 'open', updated_at: iso(60) }],
      },
    );
    dbUrl = await createTestDatabase('planner_it_github');
    app = await startTestApp(dbUrl, gh);
    c = new Client(app.base);
  });

  after(async () => {
    await app?.close();
    await gh?.stop();
  });

  test('login exige state válido (proteção contra CSRF no OAuth)', async () => {
    const res = await c.raw('GET', '/auth/github/callback?code=x&state=forjado');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/entrar?erro=state');
  });

  test('autenticação (OAuth com PKCE) e autorização (instalação) são separadas', async () => {
    const start = await c.raw('GET', '/auth/github/login');
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.get('location')!);
    assert.equal(authorize.pathname, '/login/oauth/authorize');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const state = authorize.searchParams.get('state')!;
    gh.issuedCodes.add('codigo-1');
    const cb = await c.raw('GET', `/auth/github/callback?code=codigo-1&state=${state}`);
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/');
    const s = await c.json('GET', '/api/session');
    assert.equal(s.data.user.login, 'dev-teste');
    assert.equal(s.data.githubLinked, true);
    // Token guardado criptografado, nunca em texto puro
    const tok = await app.deps.pool.query<{ access_token_enc: string }>('select access_token_enc from planner.github_user_tokens');
    assert.ok(!tok.rows[0].access_token_enc.includes('ghu_fake_user_token'));
    // Repositórios autorizados chegam desativados até o usuário escolher
    const integ = await c.json('GET', '/api/integration');
    assert.deepEqual(integ.data.repositories.map((r: any) => [r.fullName, r.enabled]), [['acme/api', false], ['acme/web', false]]);
    // Instalação: redireciona para a página da App com state
    const inst = await c.raw('GET', '/auth/github/install');
    assert.match(inst.headers.get('location')!, /\/apps\/planejador-teste\/installations\/new\?state=/);
  });

  test('não permite ativar repositório não autorizado ao usuário', async () => {
    const r = await c.json('PUT', '/api/integration/repositories/999', { enabled: true });
    assert.equal(r.status, 404);
  });

  test('sincronização importa issues abertas com paginação, ignora PRs e fechadas', async () => {
    for (const id of [101, 102]) assert.equal((await c.json('PUT', `/api/integration/repositories/${id}`, { enabled: true })).status, 200);
    const r = await c.json('POST', '/api/integration/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.results.every((x: any) => x.ok), JSON.stringify(r.data));
    const all = await tasks();
    const api = all.filter((t) => t.repository?.fullName === 'acme/api').map((t) => t.issue.number).sort();
    assert.deepEqual(api, [1, 2, 5]);
    assert.equal(all.filter((t) => t.repository?.fullName === 'acme/web').length, 1);
    // Paginação: perPage do falso = 2, então houve mais de uma página
    assert.ok(gh.requests.filter((q) => q.path === '/repos/acme/api/issues').length >= 2);
    // Sincronizar de novo não duplica
    await c.json('POST', '/api/integration/sync', {});
    assert.equal((await tasks()).length, all.length);
  });

  test('campos de planejamento são locais; título de issue pertence ao GitHub', async () => {
    const t = await taskByIssue('acme/api', 1);
    const ok = await c.json('PATCH', `/api/tasks/${t.id}`, { priority: 'high', estimateMinutes: 60, plannedDate: '2026-12-01' });
    assert.equal(ok.status, 200);
    const blocked = await c.json('PATCH', `/api/tasks/${t.id}`, { title: 'Outro título' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'github_owned');
  });

  test('webhook: assinatura inválida é rejeitada e nada é gravado', async () => {
    const r = await sendWebhook(app.base, 'push', { ...repoPayload('acme/api', 101) }, { secret: 'errado', deliveryId: 'assinatura-ruim' });
    assert.equal(r.status, 401);
    assert.equal(await deliveryStatus('assinatura-ruim'), undefined);
  });

  test('commit relacionado registra atividade sem concluir e entrega duplicada não duplica', async () => {
    const payload = {
      ...repoPayload('acme/api', 101),
      ref: 'refs/heads/feat/1-login',
      created: false,
      deleted: false,
      commits: [{ id: 'abc1234def5678', message: 'Adiciona callback OAuth (#1)\n\ncorpo', url: 'https://github.com/acme/api/commit/abc1234', timestamp: iso(5) }],
    };
    const first = await sendWebhook(app.base, 'push', payload, { deliveryId: 'push-1' });
    assert.equal(first.status, 202);
    assert.equal(await processed('push-1'), 'processed');
    const dup = await sendWebhook(app.base, 'push', payload, { deliveryId: 'push-1' });
    assert.equal(dup.status, 200);
    assert.equal(dup.data.duplicate, true);
    // Mesmo commit em outra entrega (ex.: push em outra branch) também não duplica o evento
    const again = await sendWebhook(app.base, 'push', payload, { deliveryId: 'push-2' });
    await processed(again.deliveryId);
    const t = await taskByIssue('acme/api', 1);
    assert.notEqual(t.status, 'done');
    const d = await detail(t.id);
    assert.equal(d.events.filter((e: any) => e.kind === 'commit').length, 1);
    assert.ok(d.refs.some((r: any) => r.kind === 'commit' && r.key === 'abc1234def5678'));
    assert.ok(d.refs.some((r: any) => r.kind === 'branch' && r.title === 'feat/1-login'));
  });

  test('"#1" em acme/web não é associado à issue #1 de acme/api; dono/repo#N só se acompanhado', async () => {
    const payload = {
      ...repoPayload('acme/web', 102),
      ref: 'refs/heads/main',
      commits: [
        { id: 'web0001', message: 'Ajusta tela (#1)', url: 'u', timestamp: iso(4) },
        { id: 'web0002', message: 'Relaciona acme/api#2 e outro/lib#3', url: 'u', timestamp: iso(3) },
      ],
    };
    const r = await sendWebhook(app.base, 'push', payload);
    await processed(r.deliveryId);
    const apiIssue1 = await detail((await taskByIssue('acme/api', 1)).id);
    assert.ok(!apiIssue1.refs.some((x: any) => x.key === 'web0001'), 'commit do web não pode ir para api#1');
    const web1 = await detail((await taskByIssue('acme/web', 1)).id);
    assert.ok(web1.refs.some((x: any) => x.key === 'web0001'));
    const api2 = await detail((await taskByIssue('acme/api', 2)).id);
    assert.ok(api2.refs.some((x: any) => x.key === 'web0002'), 'referência cruzada explícita a repositório acompanhado');
  });

  test('PR aberto e pronto para revisão move para "Em revisão"; rascunho não move', async () => {
    const t2 = await taskByIssue('acme/api', 2);
    const draft = { number: 10, title: 'WIP paginação', body: 'Fixes #2', state: 'open', draft: true, merged: false, html_url: 'https://github.com/acme/api/pull/10', updated_at: iso(3), head: { ref: 'feat/2-paginacao', repo: { id: 101 } } };
    let r = await sendWebhook(app.base, 'pull_request', { ...repoPayload('acme/api', 101), action: 'opened', pull_request: draft });
    await processed(r.deliveryId);
    assert.equal((await taskByIssue('acme/api', 2)).status, 'todo');
    r = await sendWebhook(app.base, 'pull_request', { ...repoPayload('acme/api', 101), action: 'ready_for_review', pull_request: { ...draft, draft: false, updated_at: iso(2) } });
    await processed(r.deliveryId);
    assert.equal((await taskByIssue('acme/api', 2)).status, 'in_review');
    const d = await detail(t2.id);
    assert.ok(d.refs.some((x: any) => x.kind === 'pull_request' && x.key === 'acme/api#10' && x.state === 'open'));
  });

  test('vínculo informado pela API (closingIssuesReferences) também conta', async () => {
    gh.repo('acme/api').closingRefs[11] = [{ owner: 'acme', repo: 'api', number: 5 }];
    const pr = { number: 11, title: 'Cache', body: 'sem referência no texto', state: 'open', draft: false, merged: false, html_url: 'x', updated_at: iso(2), head: { ref: 'cache', repo: { id: 101 } } };
    const r = await sendWebhook(app.base, 'pull_request', { ...repoPayload('acme/api', 101), action: 'opened', pull_request: pr });
    await processed(r.deliveryId);
    assert.equal((await taskByIssue('acme/api', 5)).status, 'in_review');
  });

  test('PR fechado sem merge registra sem concluir; merge sem issue fechada não conclui', async () => {
    const base = { number: 10, title: 'Paginação', body: 'Fixes #2', draft: false, html_url: 'x', head: { ref: 'feat/2-paginacao', repo: { id: 101 } } };
    let r = await sendWebhook(app.base, 'pull_request', { ...repoPayload('acme/api', 101), action: 'closed', pull_request: { ...base, state: 'closed', merged: false, updated_at: iso(1.5) } });
    await processed(r.deliveryId);
    let t = await taskByIssue('acme/api', 2);
    assert.notEqual(t.status, 'done');
    assert.ok((await detail(t.id)).events.some((e: any) => e.kind === 'pr_closed'));
    // Merge: o servidor confirma no GitHub; a issue ainda está aberta → não conclui
    r = await sendWebhook(app.base, 'pull_request', { ...repoPayload('acme/api', 101), action: 'closed', pull_request: { ...base, state: 'closed', merged: true, updated_at: iso(1) } });
    await processed(r.deliveryId);
    t = await taskByIssue('acme/api', 2);
    assert.notEqual(t.status, 'done');
    assert.ok((await detail(t.id)).events.some((e: any) => e.kind === 'pr_merged'));
    assert.ok(gh.requests.some((q) => q.method === 'GET' && q.path === '/repos/acme/api/issues/2'), 'consultou a issue após o merge');
  });

  test('issue encerrada conclui; evento antigo não sobrescreve; reabertura volta para "A fazer" e preserva histórico', async () => {
    const issue = gh.repo('acme/api').issues.find((i) => i.number === 2)!;
    const closedAt = new Date().toISOString();
    let r = await sendWebhook(app.base, 'issues', { ...repoPayload('acme/api', 101), action: 'closed', issue: { ...issue, state: 'closed', updated_at: closedAt, html_url: 'x' } });
    await processed(r.deliveryId);
    let t = await taskByIssue('acme/api', 2);
    assert.equal(t.status, 'done');
    assert.equal(t.issue.state, 'closed');
    // Evento "reopened" ATRASADO (updated_at anterior ao fechamento) é ignorado
    r = await sendWebhook(app.base, 'issues', { ...repoPayload('acme/api', 101), action: 'reopened', issue: { ...issue, state: 'open', updated_at: iso(10), html_url: 'x' } });
    await processed(r.deliveryId);
    t = await taskByIssue('acme/api', 2);
    assert.equal(t.status, 'done', 'evento antigo não pode reabrir');
    // Reabertura real (mais recente)
    r = await sendWebhook(app.base, 'issues', { ...repoPayload('acme/api', 101), action: 'reopened', issue: { ...issue, state: 'open', updated_at: new Date(Date.now() + 1000).toISOString(), html_url: 'x' } });
    await processed(r.deliveryId);
    t = await taskByIssue('acme/api', 2);
    assert.equal(t.status, 'todo');
    const d = await detail(t.id);
    const kinds = d.events.map((e: any) => e.kind);
    for (const k of ['issue_reopened', 'issue_closed', 'pr_merged', 'pr_ready', 'issue_imported']) assert.ok(kinds.includes(k), `histórico preserva ${k}`);
  });

  test('concluir tarefa vinculada encerra a issue no GitHub; falha não mostra conclusão falsa', async () => {
    const t5 = await taskByIssue('acme/api', 5);
    gh.failures.push({ re: /^PATCH \/repos\/acme\/api\/issues\/5$/, status: 500, times: 10 });
    const fail = await c.json('POST', `/api/tasks/${t5.id}/status`, { status: 'done' });
    assert.equal(fail.status, 502);
    assert.equal(fail.data.code, 'github_failed');
    assert.notEqual((await taskByIssue('acme/api', 5)).status, 'done');
    assert.ok((await detail(t5.id)).events.some((e: any) => e.kind === 'github_error'));
    gh.failures = [];
    const ok = await c.json('POST', `/api/tasks/${t5.id}/status`, { status: 'done' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.github, 'closed');
    assert.equal(gh.repo('acme/api').issues.find((i) => i.number === 5)!.state, 'closed');
    // Usou o token do usuário (atribuição correta no GitHub)
    const patch = gh.requests.filter((q) => q.method === 'PATCH').at(-1)!;
    assert.equal(patch.auth, 'Bearer ghu_fake_user_token');
    // Movimentos entre colunas abertas são locais (não chamam o GitHub)
    const t1 = await taskByIssue('acme/api', 1);
    const before = gh.requests.length;
    await c.json('POST', `/api/tasks/${t1.id}/status`, { status: 'in_progress' });
    assert.equal(gh.requests.length, before);
  });

  test('limite de taxa curto é aguardado e falhas temporárias são repetidas na sincronização', async () => {
    gh.failures.push({ re: /^GET \/repos\/acme\/web\/issues$/, status: 502, times: 1 });
    gh.failures.push({ re: /^GET \/repos\/acme\/web\/pulls$/, status: 429, times: 1, headers: { 'retry-after': '1' } });
    const r = await c.json('POST', '/api/integration/sync', { repositoryId: 102 });
    assert.equal(r.status, 200);
    assert.equal(r.data.results[0].ok, true, JSON.stringify(r.data));
  });

  test('falha de processamento fica registrada e pode ser reprocessada', async () => {
    // Entrega válida, mas o processamento quebra (payload sem "issue")
    const r = await sendWebhook(app.base, 'issues', { ...repoPayload('acme/api', 101), action: 'edited' });
    assert.equal(await processed(r.deliveryId), 'failed');
    await app.deps.pool.query(
      `update planner.webhook_deliveries set payload = jsonb_set(payload, '{issue}', $2::jsonb) where delivery_id = $1`,
      [r.deliveryId, JSON.stringify({ number: 1, title: 'Login com GitHub (editado)', body: 'x', state: 'open', updated_at: new Date(Date.now() + 2000).toISOString(), html_url: 'x' })],
    );
    const re = await c.json('POST', '/api/integration/reprocess');
    assert.equal(re.status, 200);
    assert.equal(await deliveryStatus(r.deliveryId), 'processed');
    assert.equal((await taskByIssue('acme/api', 1)).title, 'Login com GitHub (editado)');
  });

  test('outro usuário não acessa tarefas alheias', async () => {
    const other = new Client(app.base);
    await other.json('POST', '/api/demo/start');
    const t1 = await taskByIssue('acme/api', 1);
    assert.equal((await other.json('GET', `/api/tasks/${t1.id}`)).status, 404);
    assert.equal((await other.json('PATCH', `/api/tasks/${t1.id}`, { priority: 'low' })).status, 404);
    assert.equal((await other.json('POST', '/api/integration/sync', {})).status, 409);
  });

  test('mutações sem o cabeçalho anti-CSRF são bloqueadas', async () => {
    const res = await c.raw('POST', '/api/tasks', { body: { title: 'x' }, headers: { 'x-requested-with': '' } });
    assert.equal(res.status, 403);
  });

  test('dados persistem após reiniciar a aplicação', async () => {
    const before = (await tasks()).length;
    await app.close();
    app = await startTestApp(dbUrl, gh);
    c.base = app.base;
    assert.equal((await c.json('GET', '/api/session')).data.user.login, 'dev-teste');
    assert.equal((await tasks()).length, before);
    assert.equal((await taskByIssue('acme/api', 5)).status, 'done');
  });

  test('desconectar remove o token e desativa os repositórios', async () => {
    const r = await c.json('POST', '/api/integration/disconnect');
    assert.equal(r.status, 200);
    const integ = await c.json('GET', '/api/integration');
    assert.equal(integ.data.authenticated, false);
    assert.ok(integ.data.repositories.every((x: any) => !x.enabled));
    assert.ok((await tasks()).length > 0, 'tarefas continuam');
  });
});
