// Importação/sincronização de issues e registro de atividade (commits, branches, PRs).
import type { Queryable } from '../db/pg.ts';
import type { Deps, SessionUser } from '../deps.ts';
import { HttpError } from '../http.ts';
import { decideIssueState, decidePullRequest, isStale, prState } from '../../shared/rules.ts';
import { mergeRefs, parseBranchRef, parseTextRefs, type IssueRef } from '../../shared/refs.ts';
import type { TaskStatus } from '../../shared/types.ts';
import { addEvent } from './tasks.ts';
import { getUserToken } from './github-auth.ts';

export interface RepoRow {
  id: number;
  installation_id: number | null;
  owner: string;
  name: string;
  full_name: string;
  html_url: string | null;
}

export interface GhIssue {
  id?: number;
  node_id?: string;
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  html_url: string;
  updated_at: string;
  pull_request?: unknown;
}

export async function upsertInstallation(q: Queryable, inst: any) {
  await q.query(
    `insert into planner.installations(id, account_login, account_type, repository_selection, suspended_at, deleted_at, updated_at)
     values ($1,$2,$3,$4,$5,null, now())
     on conflict (id) do update set account_login = excluded.account_login, account_type = excluded.account_type,
       repository_selection = excluded.repository_selection, suspended_at = excluded.suspended_at, deleted_at = null, updated_at = now()`,
    [inst.id, inst.account?.login ?? 'desconhecido', inst.account?.type ?? 'User', inst.repository_selection ?? null, inst.suspended_at ?? null],
  );
}

export async function upsertRepository(q: Queryable, installationId: number, repo: any) {
  const [owner, name] = String(repo.full_name).split('/');
  await q.query(
    `insert into planner.repositories(id, installation_id, owner, name, full_name, private, html_url, removed_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,null, now())
     on conflict (id) do update set installation_id = excluded.installation_id, owner = excluded.owner, name = excluded.name,
       full_name = excluded.full_name, private = excluded.private, html_url = coalesce(excluded.html_url, planner.repositories.html_url),
       removed_at = null, updated_at = now()`,
    [repo.id, installationId, owner, name, repo.full_name, !!repo.private, repo.html_url ?? `https://github.com/${repo.full_name}`],
  );
}

/**
 * Atualiza, com o token do próprio usuário, quais instalações e repositórios
 * ele pode acessar. É isto que autoriza o usuário a ver/sincronizar um repositório.
 */
export async function refreshUserAccess(deps: Deps, user: SessionUser): Promise<{ installations: number; repositories: number }> {
  if (!deps.github) throw new HttpError(503, 'Integração com o GitHub não configurada no servidor.', 'github_not_configured');
  const token = await getUserToken(deps, user.id);
  if (!token) throw new HttpError(401, 'Sua sessão do GitHub expirou. Entre novamente com o GitHub.', 'github_reauth');
  const installations = await deps.github.paginate<any>('/user/installations', { token, itemsKey: 'installations' });
  const repos: { installationId: number; repo: any }[] = [];
  for (const inst of installations) {
    const list = await deps.github.paginate<any>(`/user/installations/${inst.id}/repositories`, { token, itemsKey: 'repositories' });
    for (const repo of list) repos.push({ installationId: inst.id, repo });
  }
  await deps.pool.tx(async (q) => {
    for (const inst of installations) await upsertInstallation(q, inst);
    await q.query('delete from planner.user_installations where user_id = $1', [user.id]);
    for (const inst of installations) {
      await q.query('insert into planner.user_installations(user_id, installation_id) values ($1,$2) on conflict do nothing', [user.id, inst.id]);
    }
    const ids = repos.map((r) => r.repo.id);
    for (const { installationId, repo } of repos) {
      await upsertRepository(q, installationId, repo);
      await q.query(
        'insert into planner.user_repositories(user_id, repository_id) values ($1,$2) on conflict do nothing',
        [user.id, repo.id],
      );
    }
    // Remove acesso a repositórios que o usuário não alcança mais.
    await q.query(
      `delete from planner.user_repositories ur using planner.repositories r
        where ur.repository_id = r.id and ur.user_id = $1 and r.is_demo = false and not (r.id = any($2::bigint[]))`,
      [user.id, ids],
    );
  });
  return { installations: installations.length, repositories: repos.length };
}

/** Insere/atualiza a tarefa vinculada a uma issue para um usuário. */
export async function applyIssue(
  q: Queryable,
  deps: Deps,
  p: { userId: string; repo: RepoRow; issue: GhIssue; origin: 'webhook' | 'sync' | 'verify'; createIfMissing: boolean },
): Promise<'created' | 'updated' | 'unchanged' | 'stale' | 'skipped'> {
  const { userId, repo, issue } = p;
  const ex = await q.query<{ id: string; status: TaskStatus; issue_state: 'open' | 'closed' | 'deleted' | null; github_updated_at: string | null; title: string; description: string }>(
    `select id, status, issue_state, github_updated_at, title, description from planner.tasks
      where user_id = $1 and repository_id = $2 and issue_number = $3 for update`,
    [userId, repo.id, issue.number],
  );
  const task = ex.rows[0];
  if (!task) {
    if (!p.createIfMissing || issue.state !== 'open') return 'skipped';
    const pos = await q.query<{ p: number | null }>(`select max(position) as p from planner.tasks where user_id = $1 and status = 'todo'`, [userId]);
    const ins = await q.query<{ id: string }>(
      `insert into planner.tasks(user_id, title, description, status, priority, repository_id, issue_number, issue_node_id,
                                 issue_state, issue_url, github_updated_at, position)
       values ($1,$2,$3,'todo','medium',$4,$5,$6,'open',$7,$8,$9)
       on conflict (user_id, repository_id, issue_number) where issue_number is not null do nothing
       returning id`,
      [userId, issue.title.slice(0, 300), issue.body ?? '', repo.id, issue.number, issue.node_id ?? null, issue.html_url, issue.updated_at, (pos.rows[0]?.p ?? 0) + 1024],
    );
    if (!ins.rows[0]) return 'unchanged';
    await addEvent(q, {
      taskId: ins.rows[0].id,
      userId,
      source: 'github',
      kind: 'issue_imported',
      message: `Importada da issue ${repo.full_name}#${issue.number}.`,
      dedupeKey: `issue:${repo.id}#${issue.number}:imported`,
    });
    return 'created';
  }
  const decision = decideIssueState(
    { status: task.status, issueState: task.issue_state, githubUpdatedAt: task.github_updated_at },
    { state: issue.state, updatedAt: issue.updated_at, title: issue.title, body: issue.body },
    deps.now().toISOString(),
  );
  if (!decision.apply) return 'stale';
  const pt = decision.patch;
  const statusChanged = pt.status !== undefined && pt.status !== task.status;
  const contentChanged = (pt.title ?? task.title) !== task.title || (pt.description ?? task.description) !== task.description;
  await q.query(
    `update planner.tasks set title = $1, description = $2, issue_state = $3, github_updated_at = $4, issue_url = $5,
            status = coalesce($6, status),
            completed_at = case when $6::text is null then completed_at when $6 = 'done' then coalesce(completed_at, now()) else null end,
            position = case when $6::text is null or $6 = status then position
                            else coalesce((select max(position) from planner.tasks where user_id = $8 and status = $6), 0) + 1024 end,
            updated_at = now()
      where id = $7`,
    [(pt.title ?? task.title).slice(0, 300), pt.description ?? task.description, pt.issueState, pt.githubUpdatedAt, issue.html_url, statusChanged ? pt.status : null, task.id, userId],
  );
  if (statusChanged || contentChanged || task.issue_state !== pt.issueState) {
    await addEvent(q, {
      taskId: task.id,
      userId,
      source: 'github',
      kind: decision.kind,
      message: statusChanged || decision.kind !== 'issue_updated' ? decision.message : 'Título/descrição atualizados a partir da issue no GitHub.',
      dedupeKey: `issue:${repo.id}#${issue.number}:${decision.kind}:${issue.updated_at}`,
      occurredAt: issue.updated_at,
    });
    return 'updated';
  }
  return 'unchanged';
}

/** Resolve uma referência para o repositório certo dentre os acompanhados pelo usuário. */
async function resolveRepo(q: Queryable, userId: string, ref: IssueRef): Promise<RepoRow | null> {
  const r = await q.query<RepoRow>(
    `select r.id, r.installation_id, r.owner, r.name, r.full_name, r.html_url
       from planner.repositories r join planner.user_repositories ur on ur.repository_id = r.id
      where ur.user_id = $1 and ur.enabled and lower(r.full_name) = lower($2) and r.removed_at is null`,
    [userId, `${ref.owner}/${ref.repo}`],
  );
  return r.rows[0] ?? null;
}

async function findLinkedTask(q: Queryable, userId: string, ref: IssueRef) {
  const repo = await resolveRepo(q, userId, ref);
  if (!repo) return null;
  const t = await q.query<{ id: string; status: TaskStatus; issue_state: string | null }>(
    'select id, status, issue_state from planner.tasks where user_id = $1 and repository_id = $2 and issue_number = $3 for update',
    [userId, repo.id, ref.number],
  );
  return t.rows[0] ? { task: t.rows[0], repo } : null;
}

async function upsertRef(
  q: Queryable,
  taskId: string,
  r: { kind: 'branch' | 'commit' | 'pull_request'; key: string; title?: string | null; url?: string | null; state?: string | null; updatedAt?: string | null },
): Promise<{ existed: boolean; stale: boolean }> {
  const prev = await q.query<{ external_updated_at: string | null }>(
    'select external_updated_at from planner.task_refs where task_id = $1 and kind = $2 and ref_key = $3',
    [taskId, r.kind, r.key],
  );
  const existed = !!prev.rows[0];
  if (existed && isStale(r.updatedAt, prev.rows[0].external_updated_at)) return { existed, stale: true };
  await q.query(
    `insert into planner.task_refs(task_id, kind, ref_key, title, url, state, external_updated_at)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (task_id, kind, ref_key) do update set title = coalesce(excluded.title, planner.task_refs.title),
       url = coalesce(excluded.url, planner.task_refs.url), state = coalesce(excluded.state, planner.task_refs.state),
       external_updated_at = coalesce(excluded.external_updated_at, planner.task_refs.external_updated_at), updated_at = now()`,
    [taskId, r.kind, r.key, r.title ?? null, r.url ?? null, r.state ?? null, r.updatedAt ?? null],
  );
  return { existed, stale: false };
}

export async function usersTrackingRepo(q: Queryable, repoId: number): Promise<string[]> {
  const r = await q.query<{ user_id: string }>(
    'select user_id from planner.user_repositories where repository_id = $1 and enabled',
    [repoId],
  );
  return r.rows.map((x) => x.user_id);
}

/** Registra commits/branch de um push. Nunca conclui tarefas. */
export async function recordPush(q: Queryable, repo: RepoRow, payload: any): Promise<number> {
  if (payload.deleted) return 0;
  const branch = String(payload.ref ?? '').replace(/^refs\/heads\//, '');
  if (!payload.ref?.startsWith('refs/heads/')) return 0; // ignora tags
  const ctx = { owner: repo.owner, repo: repo.name };
  const branchRef = parseBranchRef(branch, ctx);
  const commits: any[] = (payload.commits ?? []).slice(0, 100);
  let linked = 0;
  for (const userId of await usersTrackingRepo(q, repo.id)) {
    if (payload.created && branchRef) {
      const hit = await findLinkedTask(q, userId, branchRef);
      if (hit) {
        await upsertRef(q, hit.task.id, { kind: 'branch', key: `${repo.full_name}:${branch}`, title: branch, url: `${repo.html_url ?? ''}/tree/${encodeURIComponent(branch)}` });
        await addEvent(q, {
          taskId: hit.task.id, userId, source: 'github', kind: 'branch_created',
          message: `Branch ${branch} criada em ${repo.full_name}.`,
          dedupeKey: `branch:${repo.id}:${branch}`,
        });
        linked++;
      }
    }
    for (const c of commits) {
      const refs = mergeRefs(parseTextRefs(c.message, ctx), branchRef);
      const first = String(c.message ?? '').split('\n')[0].slice(0, 200);
      for (const ref of refs) {
        const hit = await findLinkedTask(q, userId, ref);
        if (!hit) continue;
        await upsertRef(q, hit.task.id, { kind: 'commit', key: c.id, title: first, url: c.url, updatedAt: c.timestamp ?? null });
        if (branchRef && ref.number === branchRef.number && hit.repo.id === repo.id) {
          await upsertRef(q, hit.task.id, { kind: 'branch', key: `${repo.full_name}:${branch}`, title: branch, url: `${repo.html_url ?? ''}/tree/${encodeURIComponent(branch)}` });
        }
        const added = await addEvent(q, {
          taskId: hit.task.id, userId, source: 'github', kind: 'commit',
          message: `Commit ${String(c.id).slice(0, 7)} em ${repo.full_name}@${branch}: ${first}`,
          data: { sha: c.id, closing: ref.closing },
          dedupeKey: `commit:${c.id}`,
          occurredAt: c.timestamp ?? null,
        });
        if (added) linked++;
      }
    }
  }
  return linked;
}

export interface GhPull {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  html_url: string;
  updated_at: string;
  head?: { ref?: string; repo?: { id?: number } | null };
}

/**
 * Vincula um PR às tarefas referenciadas e aplica as regras de status.
 * Retorna as issues cuja situação deve ser confirmada no GitHub (após merge).
 */
export async function recordPullRequest(
  q: Queryable,
  repo: RepoRow,
  pr: GhPull,
  action: string,
  apiRefs: { owner: string; repo: string; number: number }[] = [],
): Promise<{ verify: { userId: string; repo: RepoRow; number: number }[]; linked: number }> {
  const ctx = { owner: repo.owner, repo: repo.name };
  const merged = !!(pr.merged || pr.merged_at);
  const sameRepoBranch = !pr.head?.repo?.id || pr.head.repo.id === repo.id;
  const refs = mergeRefs(
    parseTextRefs(pr.title, ctx),
    parseTextRefs(pr.body, ctx),
    sameRepoBranch ? parseBranchRef(pr.head?.ref, ctx) : null,
    apiRefs.map((r) => ({ ...r, closing: true })),
  );
  const verify: { userId: string; repo: RepoRow; number: number }[] = [];
  let linked = 0;
  const state = prState({ draft: !!pr.draft, merged, state: pr.state });
  for (const userId of await usersTrackingRepo(q, repo.id)) {
    for (const ref of refs) {
      const hit = await findLinkedTask(q, userId, ref);
      if (!hit) continue;
      const key = `${repo.full_name}#${pr.number}`;
      const up = await upsertRef(q, hit.task.id, { kind: 'pull_request', key, title: pr.title, url: pr.html_url, state, updatedAt: pr.updated_at });
      if (up.stale) continue; // evento antigo: não sobrescreve
      const effectiveAction = action === 'sync' ? (up.existed ? 'sync_known' : 'sync_new') : action;
      const d = decidePullRequest(hit.task, { action: effectiveAction, draft: !!pr.draft, merged, state: pr.state, number: pr.number, title: pr.title });
      if (d.moveTo && hit.task.status !== d.moveTo && hit.task.status !== 'done') {
        await q.query(
          `update planner.tasks set status = $1, position = coalesce((select max(position) from planner.tasks where user_id = $3 and status = $1), 0) + 1024,
                  updated_at = now() where id = $2`,
          [d.moveTo, hit.task.id, userId],
        );
      }
      if (d.kind !== 'pr_updated') {
        await addEvent(q, {
          taskId: hit.task.id, userId, source: 'github', kind: d.kind,
          message: `${d.message.replace(`PR #${pr.number}`, `PR ${key}`)} (${pr.title})`,
          data: { pr: pr.number, repo: repo.full_name, state },
          dedupeKey: `pr:${key}:${d.kind}:${pr.updated_at}`,
          occurredAt: pr.updated_at,
        });
      }
      linked++;
      if (d.verifyIssueClosed && hit.task.status !== 'done') verify.push({ userId, repo: hit.repo, number: ref.number });
    }
  }
  return { verify, linked };
}

/** Após merge: consulta a issue no GitHub e conclui a tarefa somente se a issue estiver fechada. */
export async function verifyIssues(deps: Deps, list: { userId: string; repo: RepoRow; number: number }[]) {
  if (!deps.github) return;
  for (const v of list) {
    if (!v.repo.installation_id) continue;
    try {
      const token = await deps.github.installationToken(v.repo.installation_id);
      const issue = await deps.github.request<GhIssue>('GET', `/repos/${v.repo.owner}/${v.repo.name}/issues/${v.number}`, { token });
      await deps.pool.tx((q) => applyIssue(q, deps, { userId: v.userId, repo: v.repo, issue, origin: 'verify', createIfMissing: false }));
    } catch (e) {
      deps.log.warn('não foi possível confirmar estado da issue após merge', { repo: v.repo.full_name, issue: v.number, error: (e as Error).message });
    }
  }
}

/** Sincronização manual de um repositório: issues (com paginação) e PRs recentes. */
export async function syncRepository(deps: Deps, user: SessionUser, repositoryId: number) {
  if (!deps.github) throw new HttpError(503, 'Integração com o GitHub não configurada no servidor.', 'github_not_configured');
  const r = await deps.pool.query<RepoRow & { enabled: boolean; last_issues_cursor: string | null; deleted_at: string | null; suspended_at: string | null }>(
    `select r.id, r.installation_id, r.owner, r.name, r.full_name, r.html_url, ur.enabled, ur.last_issues_cursor, i.deleted_at, i.suspended_at
       from planner.user_repositories ur
       join planner.repositories r on r.id = ur.repository_id
       left join planner.installations i on i.id = r.installation_id
      where ur.user_id = $1 and ur.repository_id = $2 and r.is_demo = false`,
    [user.id, repositoryId],
  );
  const repo = r.rows[0];
  if (!repo) throw new HttpError(404, 'Repositório não autorizado para este usuário.');
  if (!repo.enabled) throw new HttpError(409, 'Ative o repositório antes de sincronizar.');
  if (!repo.installation_id || repo.deleted_at) throw new HttpError(409, 'A GitHub App não está mais instalada para este repositório.');
  if (repo.suspended_at) throw new HttpError(409, 'A instalação da GitHub App está suspensa.');

  await deps.pool.query(`update planner.user_repositories set sync_status = 'running', sync_error = null where user_id = $1 and repository_id = $2`, [user.id, repositoryId]);
  const stats = { created: 0, updated: 0, stale: 0, prsLinked: 0 };
  try {
    const token = await deps.github.installationToken(repo.installation_id);
    // Primeira sincronização: só issues abertas. Depois: tudo que mudou desde o último cursor
    // (com 1 dia de margem), para refletir encerramentos e reaberturas perdidos.
    const since = repo.last_issues_cursor ? new Date(Date.parse(repo.last_issues_cursor) - 86_400_000).toISOString() : undefined;
    const issues = await deps.github.paginate<GhIssue>(`/repos/${repo.owner}/${repo.name}/issues`, {
      token,
      query: { state: since ? 'all' : 'open', sort: 'updated', direction: 'desc', since },
      maxPages: 20,
    });
    let cursor = repo.last_issues_cursor;
    for (const issue of issues) {
      if (issue.pull_request) continue;
      const res = await deps.pool.tx((q) => applyIssue(q, deps, { userId: user.id, repo, issue, origin: 'sync', createIfMissing: true }));
      if (res === 'created') stats.created++;
      if (res === 'updated') stats.updated++;
      if (res === 'stale') stats.stale++;
      if (!cursor || issue.updated_at > cursor) cursor = issue.updated_at;
    }
    // Tarefas vinculadas cujas issues fecharam antes do cursor inicial (ex.: primeira sync só pega abertas):
    if (!since) {
      const openLocal = await deps.pool.query<{ issue_number: number }>(
        `select issue_number from planner.tasks where user_id = $1 and repository_id = $2 and issue_state = 'open'`,
        [user.id, repo.id],
      );
      const seen = new Set(issues.map((i) => i.number));
      for (const t of openLocal.rows) {
        if (seen.has(t.issue_number)) continue;
        const issue = await deps.github.request<GhIssue>('GET', `/repos/${repo.owner}/${repo.name}/issues/${t.issue_number}`, { token });
        const res = await deps.pool.tx((q) => applyIssue(q, deps, { userId: user.id, repo, issue, origin: 'sync', createIfMissing: false }));
        if (res === 'updated') stats.updated++;
      }
    }
    // PRs recentes (uma página): vincula e aplica regras de revisão.
    const pulls = await deps.github.request<GhPull[]>('GET', `/repos/${repo.owner}/${repo.name}/pulls`, {
      token,
      query: { state: 'all', sort: 'updated', direction: 'desc', per_page: 50 },
    });
    const verify: { userId: string; repo: RepoRow; number: number }[] = [];
    for (const pr of pulls) {
      if (since && pr.updated_at < since) continue;
      if (!since && pr.state !== 'open') continue;
      const res = await deps.pool.tx((q) => recordPullRequest(q, repo, pr, 'sync'));
      stats.prsLinked += res.linked;
      verify.push(...res.verify.filter((v) => v.userId === user.id));
    }
    await verifyIssues(deps, verify);
    await deps.pool.query(
      `update planner.user_repositories set sync_status = 'ok', sync_error = null, last_synced_at = now(), last_issues_cursor = $3
        where user_id = $1 and repository_id = $2`,
      [user.id, repositoryId, cursor],
    );
    return stats;
  } catch (e) {
    const message = (e as Error).message;
    await deps.pool.query(
      `update planner.user_repositories set sync_status = 'error', sync_error = $3 where user_id = $1 and repository_id = $2`,
      [user.id, repositoryId, message.slice(0, 500)],
    );
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, `Falha na sincronização de ${repo.full_name}: ${message}`, 'sync_failed');
  }
}
