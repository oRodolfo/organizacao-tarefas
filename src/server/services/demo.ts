// Modo de demonstração: usuário e dados de exemplo, sem nenhuma conexão com o GitHub.
// Repositórios de exemplo têm id negativo e is_demo = true; não têm URL do GitHub.
import type { Queryable } from '../db/pg.ts';
import type { Deps } from '../deps.ts';
import { addDays, todayIn } from '../../shared/dates.ts';
import { addEvent } from './tasks.ts';

const DEMO_REPOS = [
  { id: -1, owner: 'exemplo', name: 'loja-api' },
  { id: -2, owner: 'exemplo', name: 'painel-web' },
];

export async function ensureDemoRepos(q: Queryable) {
  for (const r of DEMO_REPOS) {
    await q.query(
      `insert into planner.repositories(id, installation_id, owner, name, full_name, private, html_url, is_demo)
       values ($1, null, $2, $3, $4, false, null, true) on conflict (id) do nothing`,
      [r.id, r.owner, r.name, `${r.owner}/${r.name}`],
    );
  }
}

export async function createDemoUser(deps: Deps): Promise<string> {
  return deps.pool.tx(async (q) => {
    await ensureDemoRepos(q);
    const u = await q.query<{ id: string }>(
      `insert into planner.users(login, name, is_demo, timezone) values ('demo', 'Pessoa de demonstração', true, $1) returning id`,
      [deps.config.defaultTimezone],
    );
    const userId = u.rows[0].id;
    for (const r of DEMO_REPOS) {
      await q.query(`insert into planner.user_repositories(user_id, repository_id, enabled, sync_status) values ($1,$2,true,'never')`, [userId, r.id]);
    }
    await seedDemoTasks(deps, q, userId);
    return userId;
  });
}

export async function resetDemoData(deps: Deps, userId: string) {
  await deps.pool.tx(async (q) => {
    await q.query('delete from planner.tasks where user_id = $1', [userId]);
    await seedDemoTasks(deps, q, userId);
  });
}

async function seedDemoTasks(deps: Deps, q: Queryable, userId: string) {
  const today = todayIn(deps.config.defaultTimezone, deps.now());
  const d = (n: number) => addDays(today, n);
  type Seed = {
    title: string; description?: string; status?: string; priority?: string; planned?: string | null; due?: string | null;
    estimate?: number | null; repo?: number; issue?: number; refs?: { kind: string; key: string; title: string; state?: string }[]; events?: { kind: string; message: string; minutesAgo: number }[];
  };
  const seeds: Seed[] = [
    { title: 'Revisar fluxo de checkout', description: 'Conferir validação de cupom e cálculo de frete.', status: 'in_progress', priority: 'high', planned: d(0), due: d(5), estimate: 90, repo: -1, issue: 42,
      refs: [{ kind: 'branch', key: 'exemplo/loja-api:feat/42-checkout', title: 'feat/42-checkout' }, { kind: 'commit', key: 'a1b2c3d4e5f6', title: 'ajusta cálculo do frete (#42)' }],
      events: [{ kind: 'commit', message: 'Commit a1b2c3d em exemplo/loja-api@feat/42-checkout: ajusta cálculo do frete (#42)', minutesAgo: 35 }] },
    { title: 'Corrigir paginação da listagem de pedidos', status: 'in_review', priority: 'urgent', planned: d(0), due: d(1), estimate: 45, repo: -1, issue: 57,
      refs: [{ kind: 'pull_request', key: 'exemplo/loja-api#58', title: 'Corrige paginação de pedidos', state: 'open' }],
      events: [{ kind: 'pr_ready', message: 'PR exemplo/loja-api#58 pronto para revisão — tarefa movida para Em revisão.', minutesAgo: 80 }] },
    { title: 'Escrever testes do componente de filtros', priority: 'medium', planned: d(0), estimate: 60, repo: -2, issue: 12 },
    { title: 'Responder e-mail do orientador do TCC', priority: 'medium', planned: d(0), estimate: 15 },
    { title: 'Ler documentação de webhooks do GitHub', status: 'done', priority: 'low', planned: d(0), estimate: 30 },
    { title: 'Atualizar dependências do painel', priority: 'medium', planned: d(-2), estimate: 40, repo: -2, issue: 9 },
    { title: 'Organizar notas da reunião de sprint', priority: 'low', planned: d(-1), estimate: 20 },
    { title: 'Implementar exportação CSV de relatórios', priority: 'high', planned: d(1), due: d(7), estimate: 120, repo: -2, issue: 15 },
    { title: 'Estudar padrões de projeto: Strategy', priority: 'medium', planned: d(2), estimate: 50 },
    { title: 'Configurar CI com testes de navegador', priority: 'medium', planned: d(3), estimate: 75, repo: -1, issue: 61 },
    { title: 'Refatorar serviço de autenticação', priority: 'low', planned: null, estimate: 180, repo: -1, issue: 33 },
    { title: 'Preparar apresentação do projeto interdisciplinar', priority: 'high', planned: null, due: d(9), estimate: 120 },
  ];
  let pos = 1024;
  for (const s of seeds) {
    const status = s.status ?? 'todo';
    const r = await q.query<{ id: string }>(
      `insert into planner.tasks(user_id, title, description, status, priority, planned_date, due_date, estimate_minutes, position,
                                 completed_at, repository_id, issue_number, issue_state)
       values ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9, case when $4 = 'done' then now() else null end, $10, $11, $12) returning id`,
      [userId, s.title, s.description ?? '', status, s.priority ?? 'medium', s.planned ?? null, s.due ?? null, s.estimate ?? null, (pos += 1024),
        s.repo ?? null, s.issue ?? null, s.issue ? (status === 'done' ? 'closed' : 'open') : null],
    );
    const taskId = r.rows[0].id;
    await addEvent(q, { taskId, userId, source: 'manual', kind: 'created', message: 'Tarefa criada (dados de exemplo).' });
    for (const ref of s.refs ?? []) {
      await q.query(
        `insert into planner.task_refs(task_id, kind, ref_key, title, url, state) values ($1,$2,$3,$4,null,$5)`,
        [taskId, ref.kind, ref.key, `${ref.title} [exemplo]`, ref.state ?? null],
      );
    }
    for (const e of s.events ?? []) {
      await addEvent(q, {
        taskId, userId, source: 'demo', kind: e.kind, message: `${e.message} [exemplo]`,
        occurredAt: new Date(deps.now().getTime() - e.minutesAgo * 60_000).toISOString(),
      });
    }
  }
}
