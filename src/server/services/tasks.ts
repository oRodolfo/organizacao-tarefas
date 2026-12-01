import type { Queryable } from '../db/pg.ts';
import type { Deps, SessionUser } from '../deps.ts';
import { HttpError } from '../http.ts';
import type { Priority, Task, TaskDetail, TaskEvent, TaskRef, TaskStatus } from '../../shared/types.ts';
import { PRIORITY_RANK, STATUS_LABEL } from '../../shared/types.ts';
import { addDays, todayIn } from '../../shared/dates.ts';
import { getUserToken } from './github-auth.ts';

export const TASK_SELECT = `
  select t.*, r.full_name as repo_full_name, r.html_url as repo_html_url, r.is_demo as repo_is_demo,
         r.installation_id as repo_installation_id, r.owner as repo_owner, r.name as repo_name,
         le.kind as le_kind, le.message as le_message, le.source as le_source, le.occurred_at as le_occurred_at
    from planner.tasks t
    left join planner.repositories r on r.id = t.repository_id
    left join lateral (
      select kind, message, source, occurred_at from planner.task_events e
       where e.task_id = t.id and e.source in ('github','demo') and e.kind <> 'issue_imported'
       order by occurred_at desc, id desc limit 1
    ) le on true`;

export interface TaskRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  planned_date: string | null;
  due_date: string | null;
  estimate_minutes: number | null;
  position: number;
  completed_at: string | null;
  repository_id: number | null;
  issue_number: number | null;
  issue_state: 'open' | 'closed' | 'deleted' | null;
  issue_url: string | null;
  github_updated_at: string | null;
  created_at: string;
  updated_at: string;
  repo_full_name: string | null;
  repo_html_url: string | null;
  repo_is_demo: boolean | null;
  repo_installation_id: number | null;
  repo_owner: string | null;
  repo_name: string | null;
  le_kind: string | null;
  le_message: string | null;
  le_source: TaskEvent['source'] | null;
  le_occurred_at: string | null;
}

export function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    plannedDate: r.planned_date,
    dueDate: r.due_date,
    estimateMinutes: r.estimate_minutes,
    position: r.position,
    completedAt: r.completed_at,
    repository: r.repository_id
      ? { id: r.repository_id, fullName: r.repo_full_name ?? '', htmlUrl: r.repo_html_url, isDemo: !!r.repo_is_demo }
      : null,
    issue: r.issue_number ? { number: r.issue_number, state: r.issue_state, url: r.issue_url } : null,
    lastActivity: r.le_kind
      ? { kind: r.le_kind, message: r.le_message ?? '', source: r.le_source ?? 'github', occurredAt: r.le_occurred_at ?? '' }
      : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function addEvent(
  q: Queryable,
  e: {
    taskId: string;
    userId: string;
    source: TaskEvent['source'];
    kind: string;
    message: string;
    data?: unknown;
    dedupeKey?: string | null;
    occurredAt?: string | null;
  },
): Promise<boolean> {
  const r = await q.query(
    `insert into planner.task_events(task_id, user_id, source, kind, message, data, dedupe_key, occurred_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7, coalesce($8::timestamptz, now()))
     on conflict (task_id, dedupe_key) where dedupe_key is not null do nothing`,
    [e.taskId, e.userId, e.source, e.kind, e.message, JSON.stringify(e.data ?? {}), e.dedupeKey ?? null, e.occurredAt ?? null],
  );
  return r.rowCount > 0;
}

export async function getTaskRow(q: Queryable, userId: string, taskId: string): Promise<TaskRow> {
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) throw new HttpError(404, 'Tarefa não encontrada');
  const r = await q.query<TaskRow>(`${TASK_SELECT} where t.id = $1 and t.user_id = $2`, [taskId, userId]);
  if (!r.rows[0]) throw new HttpError(404, 'Tarefa não encontrada');
  return r.rows[0];
}

export interface TaskFilters {
  status?: TaskStatus;
  repositoryId?: number | 'none';
  priority?: Priority;
  plannedFrom?: string;
  plannedTo?: string;
  planned?: 'none' | 'any';
}

export async function listTasks(deps: Deps, user: SessionUser, f: TaskFilters = {}): Promise<Task[]> {
  const where = ['t.user_id = $1'];
  const params: unknown[] = [user.id];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.status) where.push(`t.status = ${p(f.status)}`);
  if (f.priority) where.push(`t.priority = ${p(f.priority)}`);
  if (f.repositoryId === 'none') where.push('t.repository_id is null');
  else if (f.repositoryId !== undefined) where.push(`t.repository_id = ${p(f.repositoryId)}`);
  if (f.plannedFrom) where.push(`t.planned_date >= ${p(f.plannedFrom)}::date`);
  if (f.plannedTo) where.push(`t.planned_date <= ${p(f.plannedTo)}::date`);
  if (f.planned === 'none') where.push('t.planned_date is null');
  const r = await deps.pool.query<TaskRow>(
    `${TASK_SELECT} where ${where.join(' and ')} order by t.position asc, t.created_at asc`,
    params,
  );
  return r.rows.map(toTask);
}

function sortForDay(a: Task, b: Task): number {
  const sa = a.status === 'done' ? 1 : 0;
  const sb = b.status === 'done' ? 1 : 0;
  if (sa !== sb) return sa - sb;
  const pa = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (pa) return pa;
  return a.position - b.position;
}

export async function getToday(deps: Deps, user: SessionUser) {
  const today = todayIn(user.timezone, deps.now());
  const r = await deps.pool.query<TaskRow>(
    `${TASK_SELECT}
      where t.user_id = $1
        and ((t.planned_date = $2::date) or (t.planned_date < $2::date and t.status <> 'done'))`,
    [user.id, today],
  );
  const tasks = r.rows.map(toTask);
  const planned = tasks.filter((t) => t.plannedDate === today).sort(sortForDay);
  const overdue = tasks
    .filter((t) => t.plannedDate !== null && t.plannedDate < today)
    .sort((a, b) => (a.plannedDate! < b.plannedDate! ? -1 : a.plannedDate! > b.plannedDate! ? 1 : sortForDay(a, b)));
  const done = planned.filter((t) => t.status === 'done');
  const remaining = planned.filter((t) => t.status !== 'done');
  return {
    today,
    timezone: user.timezone,
    planned,
    overdue,
    summary: {
      total: planned.length,
      done: done.length,
      remainingMinutes: remaining.reduce((s, t) => s + (t.estimateMinutes ?? 0), 0),
      overdueCount: overdue.length,
      withoutEstimate: remaining.filter((t) => t.estimateMinutes === null).length,
    },
  };
}

export async function getWeek(deps: Deps, user: SessionUser, start: string) {
  const end = addDays(start, 6);
  const today = todayIn(user.timezone, deps.now());
  const [inWeek, unplanned] = await Promise.all([
    listTasks(deps, user, { plannedFrom: start, plannedTo: end }),
    deps.pool
      .query<TaskRow>(`${TASK_SELECT} where t.user_id = $1 and t.planned_date is null and t.status <> 'done' order by t.position`, [user.id])
      .then((r) => r.rows.map(toTask)),
  ]);
  return { start, end, today, timezone: user.timezone, tasks: inWeek.sort(sortForDay), unplanned };
}

export async function getTaskDetail(deps: Deps, user: SessionUser, taskId: string): Promise<TaskDetail> {
  const row = await getTaskRow(deps.pool, user.id, taskId);
  const [refs, events] = await Promise.all([
    deps.pool.query<{ kind: TaskRef['kind']; ref_key: string; title: string | null; url: string | null; state: string | null; updated_at: string }>(
      `select kind, ref_key, title, url, state, updated_at from planner.task_refs where task_id = $1 order by updated_at desc`,
      [taskId],
    ),
    deps.pool.query<{ id: number; source: TaskEvent['source']; kind: string; message: string; occurred_at: string }>(
      `select id, source, kind, message, occurred_at from planner.task_events where task_id = $1 order by occurred_at desc, id desc limit 200`,
      [taskId],
    ),
  ]);
  return {
    ...toTask(row),
    refs: refs.rows.map((r) => ({ kind: r.kind, key: r.ref_key, title: r.title, url: r.url, state: r.state, updatedAt: r.updated_at })),
    events: events.rows.map((e) => ({ id: e.id, source: e.source, kind: e.kind, message: e.message, occurredAt: e.occurred_at })),
  };
}

export interface TaskInput {
  title?: string;
  description?: string;
  priority?: Priority;
  plannedDate?: string | null;
  dueDate?: string | null;
  estimateMinutes?: number | null;
}

async function nextPosition(q: Queryable, userId: string, status: TaskStatus): Promise<number> {
  const r = await q.query<{ p: number | null }>(
    `select max(position) as p from planner.tasks where user_id = $1 and status = $2`,
    [userId, status],
  );
  return (r.rows[0]?.p ?? 0) + 1024;
}

export async function createTask(deps: Deps, user: SessionUser, input: TaskInput & { title: string }): Promise<Task> {
  const id = await deps.pool.tx(async (q) => {
    const pos = await nextPosition(q, user.id, 'todo');
    const r = await q.query<{ id: string }>(
      `insert into planner.tasks(user_id, title, description, priority, planned_date, due_date, estimate_minutes, position)
       values ($1,$2,$3,$4,$5::date,$6::date,$7,$8) returning id`,
      [user.id, input.title.trim(), input.description ?? '', input.priority ?? 'medium', input.plannedDate ?? null, input.dueDate ?? null, input.estimateMinutes ?? null, pos],
    );
    const taskId = r.rows[0].id;
    await addEvent(q, { taskId, userId: user.id, source: 'manual', kind: 'created', message: 'Tarefa criada.' });
    return taskId;
  });
  return toTask(await getTaskRow(deps.pool, user.id, id));
}

const FIELD_LABEL: Record<string, string> = {
  title: 'título',
  description: 'descrição',
  priority: 'prioridade',
  planned_date: 'data planejada',
  due_date: 'prazo',
  estimate_minutes: 'estimativa',
};

export async function updateTask(deps: Deps, user: SessionUser, taskId: string, input: TaskInput): Promise<Task> {
  await deps.pool.tx(async (q) => {
    const row = await getTaskRow(q, user.id, taskId);
    const linked = row.issue_number !== null && !row.repo_is_demo;
    if (linked && (input.title !== undefined || input.description !== undefined)) {
      if ((input.title !== undefined && input.title !== row.title) || (input.description !== undefined && input.description !== row.description)) {
        throw new HttpError(409, 'Título e descrição de tarefas vinculadas pertencem ao GitHub. Edite a issue no GitHub.', 'github_owned');
      }
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    const changes: string[] = [];
    const set = (col: string, v: unknown, cast = '') => {
      params.push(v);
      sets.push(`${col} = $${params.length}${cast}`);
      changes.push(FIELD_LABEL[col] ?? col);
    };
    if (input.title !== undefined && input.title.trim() !== row.title) set('title', input.title.trim());
    if (input.description !== undefined && input.description !== row.description) set('description', input.description);
    if (input.priority !== undefined && input.priority !== row.priority) set('priority', input.priority);
    if (input.plannedDate !== undefined && input.plannedDate !== row.planned_date) set('planned_date', input.plannedDate, '::date');
    if (input.dueDate !== undefined && input.dueDate !== row.due_date) set('due_date', input.dueDate, '::date');
    if (input.estimateMinutes !== undefined && input.estimateMinutes !== row.estimate_minutes) set('estimate_minutes', input.estimateMinutes);
    if (!sets.length) return;
    params.push(taskId, user.id);
    await q.query(
      `update planner.tasks set ${sets.join(', ')}, updated_at = now() where id = $${params.length - 1} and user_id = $${params.length}`,
      params,
    );
    let message = `Alterado: ${changes.join(', ')}.`;
    if (input.plannedDate !== undefined && input.plannedDate !== row.planned_date) {
      message = input.plannedDate
        ? `Planejada para ${input.plannedDate}${row.planned_date ? ` (antes: ${row.planned_date})` : ''}.` + (changes.length > 1 ? ` ${message}` : '')
        : `Removida do planejamento.${changes.length > 1 ? ` ${message}` : ''}`;
    }
    await addEvent(q, { taskId, userId: user.id, source: 'manual', kind: 'updated', message, data: { fields: changes } });
  });
  return toTask(await getTaskRow(deps.pool, user.id, taskId));
}

export async function deleteTask(deps: Deps, user: SessionUser, taskId: string) {
  const row = await getTaskRow(deps.pool, user.id, taskId);
  if (row.issue_number !== null && !row.repo_is_demo) {
    throw new HttpError(409, 'Tarefas vinculadas a issues não podem ser excluídas aqui. Encerre a issue ou desative o repositório.', 'linked');
  }
  await deps.pool.query('delete from planner.tasks where id = $1 and user_id = $2', [taskId, user.id]);
}

/**
 * Muda o status de uma tarefa. Para tarefas vinculadas a issues reais:
 *  - "Concluído" só é gravado depois que o GitHub confirma o encerramento da issue;
 *  - sair de "Concluído" reabre a issue no GitHub primeiro;
 *  - movimentos entre colunas abertas são organização local.
 */
export async function changeStatus(
  deps: Deps,
  user: SessionUser,
  taskId: string,
  status: TaskStatus,
  position?: number,
): Promise<{ task: Task; github: 'closed' | 'reopened' | null; demoNote?: string }> {
  const row = await getTaskRow(deps.pool, user.id, taskId);
  const linked = row.issue_number !== null && row.repository_id !== null;
  const realGithub = linked && !row.repo_is_demo && row.issue_state !== 'deleted';
  let github: 'closed' | 'reopened' | null = null;
  let ghUpdatedAt: string | null = null;
  let ghState: 'open' | 'closed' | null = null;

  const wantsClose = status === 'done' && row.issue_state !== 'closed';
  const wantsReopen = status !== 'done' && row.issue_state === 'closed';
  if (realGithub && (wantsClose || wantsReopen)) {
    const result = await setIssueState(deps, user, row, wantsClose ? 'closed' : 'open');
    github = wantsClose ? 'closed' : 'reopened';
    ghUpdatedAt = result.updatedAt;
    ghState = result.state;
  }

  await deps.pool.tx(async (q) => {
    const pos = position ?? (row.status === status ? row.position : await nextPosition(q, user.id, status));
    const linkedDemo = linked && row.repo_is_demo;
    await q.query(
      `update planner.tasks
          set status = $1, position = $2,
              completed_at = case when $1 = 'done' then coalesce(completed_at, now()) else null end,
              issue_state = coalesce($5::text, case when $6::boolean and $1 = 'done' then 'closed'
                                              when $6::boolean and $1 <> 'done' then 'open' else issue_state end),
              github_updated_at = coalesce($7::timestamptz, github_updated_at),
              updated_at = now()
        where id = $3 and user_id = $4`,
      [status, pos, taskId, user.id, ghState, linkedDemo, ghUpdatedAt],
    );
    if (row.status !== status) {
      let message = `Status alterado: ${STATUS_LABEL[row.status]} → ${STATUS_LABEL[status]}.`;
      if (github === 'closed') message = `Issue #${row.issue_number} encerrada no GitHub (confirmado) — tarefa concluída.`;
      if (github === 'reopened') message = `Issue #${row.issue_number} reaberta no GitHub (confirmado) — ${STATUS_LABEL[status]}.`;
      if (linkedDemo && (wantsClose || wantsReopen)) message += ' Modo demonstração: nenhuma issue real foi alterada.';
      await addEvent(q, {
        taskId,
        userId: user.id,
        source: github ? 'github' : 'manual',
        kind: github ? `issue_${github}_by_user` : 'status_changed',
        message,
        data: { from: row.status, to: status },
      });
    }
  });
  const task = toTask(await getTaskRow(deps.pool, user.id, taskId));
  return {
    task,
    github,
    demoNote: linked && row.repo_is_demo && (wantsClose || wantsReopen) ? 'Modo demonstração: nenhuma issue real foi alterada.' : undefined,
  };
}

async function setIssueState(
  deps: Deps,
  user: SessionUser,
  row: TaskRow,
  state: 'open' | 'closed',
): Promise<{ updatedAt: string | null; state: 'open' | 'closed' }> {
  if (!deps.github) {
    throw new HttpError(503, 'Integração com o GitHub não configurada no servidor. A tarefa não foi alterada.', 'github_not_configured');
  }
  // Confirma que o usuário ainda tem acesso ao repositório.
  const access = await deps.pool.query(
    `select 1 from planner.user_repositories ur
       join planner.repositories r on r.id = ur.repository_id
       join planner.installations i on i.id = r.installation_id
      where ur.user_id = $1 and ur.repository_id = $2 and r.removed_at is null and i.deleted_at is null and i.suspended_at is null`,
    [user.id, row.repository_id],
  );
  if (!access.rowCount) {
    throw new HttpError(403, 'Você não tem mais acesso autorizado a este repositório. A tarefa não foi alterada.', 'no_repo_access');
  }
  const userToken = await getUserToken(deps, user.id);
  const token = userToken ?? (await deps.github.installationToken(row.repo_installation_id!));
  try {
    const data = await deps.github.request<{ state: 'open' | 'closed'; updated_at: string }>(
      'PATCH',
      `/repos/${row.repo_owner}/${row.repo_name}/issues/${row.issue_number}`,
      { token, body: state === 'closed' ? { state: 'closed', state_reason: 'completed' } : { state: 'open' } },
    );
    if (data.state !== state) throw new Error(`GitHub retornou estado ${data.state}`);
    return { updatedAt: data.updated_at ?? null, state: data.state };
  } catch (e) {
    const msg = (e as Error).message;
    await addEvent(deps.pool, {
      taskId: row.id,
      userId: user.id,
      source: 'system',
      kind: 'github_error',
      message: `Falha ao ${state === 'closed' ? 'encerrar' : 'reabrir'} a issue #${row.issue_number} no GitHub: ${msg}`,
    });
    deps.log.warn('falha ao alterar issue', { repo: row.repo_full_name, issue: row.issue_number, status: (e as any).status });
    throw new HttpError(
      502,
      `Não foi possível ${state === 'closed' ? 'encerrar' : 'reabrir'} a issue no GitHub. A tarefa não foi alterada. (${msg})`,
      'github_failed',
    );
  }
}
