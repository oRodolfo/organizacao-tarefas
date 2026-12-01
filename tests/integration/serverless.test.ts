// Comportamento no modo serverless (Vercel): webhook processado antes da resposta,
// chave privada colada com "\n" escapados, lista de logins permitidos e Cron protegido.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub } from '../helpers/fake-github.ts';
import { Client, createTestDatabase, sendWebhook, startTestApp } from '../helpers/env.ts';

let gh: FakeGitHub;
let app: Awaited<ReturnType<typeof startTestApp>>;
const iso = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

before(async () => {
  gh = await new FakeGitHub().start();
  gh.repos.push({ id: 301, owner: 'eu', name: 'app', installationId: 9, closingRefs: {}, pulls: [], issues: [{ number: 7, title: 'Tela de login', body: '', state: 'open', updated_at: iso(30) }] });
  app = await startTestApp(await createTestDatabase('planner_it_serverless'), gh, {
    SERVERLESS: 'true',
    ALLOWED_GITHUB_LOGINS: 'dev-teste, OutraPessoa',
    CRON_SECRET: 'segredo-cron',
    // Como na Vercel quando a chave é colada numa linha só, com \n escapados:
    GITHUB_PRIVATE_KEY: gh.privateKeyPem.replace(/\n/g, '\\n'),
  });
});
after(async () => {
  await app?.close();
  await gh?.stop();
});

async function login(c: Client) {
  const start = await c.raw('GET', '/auth/github/login');
  const state = new URL(start.headers.get('location')!).searchParams.get('state');
  const code = `c-${Math.random()}`;
  gh.issuedCodes.add(code);
  return c.raw('GET', `/auth/github/callback?code=${code}&state=${state}`);
}

test('login permitido funciona com a chave privada colada em uma linha', async () => {
  const c = new Client(app.base);
  const r = await login(c);
  assert.equal(r.headers.get('location'), '/');
  await c.json('PUT', '/api/integration/repositories/301', { enabled: true });
  const s = await c.json('POST', '/api/integration/sync', {});
  assert.equal(s.data.results[0].ok, true, JSON.stringify(s.data));
});

test('webhook é processado antes da resposta (sem depender de trabalho em segundo plano)', async () => {
  const r = await sendWebhook(app.base, 'issues', {
    repository: { id: 301, full_name: 'eu/app', name: 'app' }, installation: { id: 9 }, action: 'closed',
    issue: { number: 7, title: 'Tela de login', body: '', state: 'closed', updated_at: new Date().toISOString(), html_url: 'x' },
  });
  assert.equal(r.status, 202);
  // Sem espera: já deve estar processado no momento em que a resposta chegou.
  const row = await app.deps.pool.query<{ status: string }>('select status from planner.webhook_deliveries where delivery_id = $1', [r.deliveryId]);
  assert.equal(row.rows[0].status, 'processed');
  const t = await app.deps.pool.query<{ status: string }>('select status from planner.tasks where issue_number = 7');
  assert.equal(t.rows[0].status, 'done');
});

test('conta fora de ALLOWED_GITHUB_LOGINS não entra e não é criada', async () => {
  gh.user = { id: 7777, login: 'intruso', name: 'X', avatar_url: null };
  const c = new Client(app.base);
  const r = await login(c);
  assert.equal(r.headers.get('location'), '/entrar?erro=nao_autorizado');
  assert.equal((await c.json('GET', '/api/session')).data.user, null);
  const u = await app.deps.pool.query('select 1 from planner.users where login = $1', ['intruso']);
  assert.equal(u.rowCount, 0);
  assert.ok(gh.requests.some((q) => q.method === 'DELETE' && q.path.endsWith('/grant')), 'autorização revogada');
});

test('cron de reprocessamento exige o segredo', async () => {
  assert.equal((await fetch(`${app.base}/api/cron/reprocess`)).status, 401);
  const ok = await fetch(`${app.base}/api/cron/reprocess`, { headers: { authorization: 'Bearer segredo-cron' } });
  assert.equal(ok.status, 200);
});
