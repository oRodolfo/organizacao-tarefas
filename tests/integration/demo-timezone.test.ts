import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, createTestDatabase, startTestApp } from '../helpers/env.ts';
import { todayIn } from '../../src/shared/dates.ts';

let app: Awaited<ReturnType<typeof startTestApp>>;
let c: Client;

before(async () => {
  app = await startTestApp(await createTestDatabase('planner_it_demo'), null);
  c = new Client(app.base);
  await c.json('POST', '/api/demo/start');
});
after(() => app?.close());

test('sem credenciais: integração aparece como pendente e o demo não finge conexão', async () => {
  const s = await c.json('GET', '/api/session');
  assert.equal(s.data.mode, 'demo');
  assert.equal(s.data.githubConfigured, false);
  assert.equal((await c.raw('GET', '/auth/github/login')).status, 503);
  assert.equal((await c.json('POST', '/api/integration/sync', {})).status, 409);
  const w = await fetch(`${app.base}/api/github/webhook`, { method: 'POST', body: '{}' });
  assert.equal(w.status, 503);
});

test('"hoje" segue o fuso configurado pelo usuário', async () => {
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Sao_Paulo']) {
    const r = await c.json('PATCH', '/api/settings', { timezone: tz });
    assert.equal(r.status, 200);
    const t = await c.json('GET', '/api/today');
    assert.equal(t.data.today, todayIn(tz));
    assert.equal(t.data.timezone, tz);
  }
  assert.equal((await c.json('PATCH', '/api/settings', { timezone: 'Lua/Base' })).status, 400);
});

test('data planejada e prazo são independentes; pendências não são reagendadas sozinhas', async () => {
  const today = todayIn('America/Sao_Paulo');
  const created = await c.json('POST', '/api/tasks', { title: 'Tarefa com prazo longo', plannedDate: today, dueDate: '2099-01-01', estimateMinutes: 30 });
  assert.equal(created.status, 201);
  const t = await c.json('GET', '/api/today');
  const mine = t.data.planned.find((x: any) => x.id === created.data.task.id);
  assert.equal(mine.dueDate, '2099-01-01');
  assert.ok(t.data.overdue.length >= 2, 'pendências de exemplo continuam como pendências');
  const again = await c.json('GET', '/api/today');
  assert.deepEqual(again.data.overdue.map((x: any) => x.plannedDate), t.data.overdue.map((x: any) => x.plannedDate));
});

test('validação de entrada', async () => {
  assert.equal((await c.json('POST', '/api/tasks', { title: '' })).status, 400);
  assert.equal((await c.json('POST', '/api/tasks', { title: 'x', plannedDate: '31/12/2026' })).status, 400);
  assert.equal((await c.json('POST', '/api/tasks', { title: 'x', estimateMinutes: -5 })).status, 400);
  assert.equal((await c.json('GET', '/api/tasks/nao-e-uuid')).status, 404);
});
