import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Deps, SessionUser } from './deps.ts';
import {
  appendSetCookie, cookie, HttpError, parseCookies, readJson, readRawBody, redirect, Router, sendJson, type Ctx,
} from './http.ts';
import { pkcePair, randomToken } from './security.ts';
import { createSession, currentUser, destroySession, requireUser } from './services/session.ts';
import {
  changeStatus, createTask, deleteTask, getTaskDetail, getToday, getWeek, listTasks, updateTask, type TaskFilters,
} from './services/tasks.ts';
import { storeUserToken, getUserToken } from './services/github-auth.ts';
import { refreshUserAccess, syncRepository } from './services/github-sync.ts';
import { processDelivery, receiveWebhook, reprocessPending } from './services/webhooks.ts';
import { createDemoUser, resetDemoData } from './services/demo.ts';
import { isIsoDate, isValidTimeZone, startOfWeek, todayIn } from '../shared/dates.ts';
import { PRIORITIES, STATUSES } from '../shared/types.ts';

const PUBLIC_DIR = path.resolve(import.meta.dirname, '../../public');

const isoDate = z.string().refine(isIsoDate, 'Data inválida (use AAAA-MM-DD)');
const taskInput = z.object({
  title: z.string().trim().min(1, 'Informe um título').max(300).optional(),
  description: z.string().max(20_000).optional(),
  priority: z.enum(PRIORITIES).optional(),
  plannedDate: isoDate.nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  estimateMinutes: z.number().int().min(0).max(10080).nullable().optional(),
});

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => i.message).join('; '), 'validation');
  return r.data;
}

/** Mutação exige cabeçalho próprio: impede CSRF (requisições cross-site não podem enviá-lo sem CORS). */
function assertCsrf(ctx: Ctx) {
  if (ctx.req.headers['x-requested-with'] !== 'planner') throw new HttpError(403, 'Requisição bloqueada (CSRF).', 'csrf');
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

export function createApp(deps: Deps) {
  const r = new Router();
  const cfg = deps.config;
  const callbackUrl = `${cfg.appUrl}/auth/github/callback`;

  const authed = (fn: (ctx: Ctx, user: SessionUser) => Promise<void>) => async (ctx: Ctx) => {
    const user = await requireUser(deps, ctx.req);
    if (ctx.req.method !== 'GET') assertCsrf(ctx);
    await fn(ctx, user);
  };

  // --- Sessão --------------------------------------------------------------
  r.get('/api/session', async (ctx) => {
    const user = await currentUser(deps, ctx.req);
    let githubLinked = false;
    if (user && !user.isDemo) {
      const t = await deps.pool.query('select 1 from planner.github_user_tokens where user_id = $1', [user.id]);
      githubLinked = !!t.rowCount;
    }
    sendJson(ctx.res, 200, {
      user,
      mode: user ? (user.isDemo ? 'demo' : 'github') : null,
      githubConfigured: cfg.githubConfigured,
      missingConfig: cfg.missingGithubConfig,
      demoEnabled: cfg.demoEnabled,
      githubLinked,
    });
  });

  r.post('/api/demo/start', async (ctx) => {
    assertCsrf(ctx);
    if (!cfg.demoEnabled) throw new HttpError(403, 'Modo de demonstração desativado neste servidor.');
    const userId = await createDemoUser(deps);
    await createSession(deps, ctx.res, userId);
    sendJson(ctx.res, 200, { ok: true });
  });

  r.post('/api/demo/reset', authed(async (ctx, user) => {
    if (!user.isDemo) throw new HttpError(403, 'Disponível apenas no modo de demonstração.');
    await resetDemoData(deps, user.id);
    sendJson(ctx.res, 200, { ok: true });
  }));

  r.post('/api/auth/logout', async (ctx) => {
    assertCsrf(ctx);
    await destroySession(deps, ctx.req, ctx.res);
    sendJson(ctx.res, 200, { ok: true });
  });

  // --- Tarefas -------------------------------------------------------------
  r.get('/api/today', authed(async (ctx, user) => sendJson(ctx.res, 200, await getToday(deps, user))));

  r.get('/api/week', authed(async (ctx, user) => {
    const start = ctx.url.searchParams.get('start');
    const base = start && isIsoDate(start) ? start : todayIn(user.timezone, deps.now());
    sendJson(ctx.res, 200, await getWeek(deps, user, startOfWeek(base)));
  }));

  r.get('/api/tasks', authed(async (ctx, user) => {
    const sp = ctx.url.searchParams;
    const f: TaskFilters = {};
    const status = sp.get('status');
    if (status && (STATUSES as readonly string[]).includes(status)) f.status = status as TaskFilters['status'];
    const priority = sp.get('priority');
    if (priority && (PRIORITIES as readonly string[]).includes(priority)) f.priority = priority as TaskFilters['priority'];
    const repo = sp.get('repo');
    if (repo === 'none') f.repositoryId = 'none';
    else if (repo && /^-?\d+$/.test(repo)) f.repositoryId = Number(repo);
    const from = sp.get('from');
    const to = sp.get('to');
    if (from && isIsoDate(from)) f.plannedFrom = from;
    if (to && isIsoDate(to)) f.plannedTo = to;
    if (sp.get('planned') === 'none') f.planned = 'none';
    sendJson(ctx.res, 200, { tasks: await listTasks(deps, user, f), today: todayIn(user.timezone, deps.now()) });
  }));

  r.post('/api/tasks', authed(async (ctx, user) => {
    const input = parse(taskInput.extend({ title: z.string().trim().min(1, 'Informe um título').max(300) }), await readJson(ctx.req));
    sendJson(ctx.res, 201, { task: await createTask(deps, user, input) });
  }));

  r.get('/api/tasks/:id', authed(async (ctx, user) => sendJson(ctx.res, 200, { task: await getTaskDetail(deps, user, ctx.params.id) })));

  r.patch('/api/tasks/:id', authed(async (ctx, user) => {
    const input = parse(taskInput, await readJson(ctx.req));
    sendJson(ctx.res, 200, { task: await updateTask(deps, user, ctx.params.id, input) });
  }));

  r.delete('/api/tasks/:id', authed(async (ctx, user) => {
    await deleteTask(deps, user, ctx.params.id);
    sendJson(ctx.res, 200, { ok: true });
  }));

  r.post('/api/tasks/:id/status', authed(async (ctx, user) => {
    const input = parse(z.object({ status: z.enum(STATUSES), position: z.number().finite().optional() }), await readJson(ctx.req));
    sendJson(ctx.res, 200, await changeStatus(deps, user, ctx.params.id, input.status, input.position));
  }));

  // --- Configurações -------------------------------------------------------
  r.get('/api/settings', authed(async (ctx, user) => sendJson(ctx.res, 200, { timezone: user.timezone, today: todayIn(user.timezone, deps.now()) })));

  r.patch('/api/settings', authed(async (ctx, user) => {
    const input = parse(z.object({ timezone: z.string().refine(isValidTimeZone, 'Fuso horário inválido') }), await readJson(ctx.req));
    await deps.pool.query('update planner.users set timezone = $1, updated_at = now() where id = $2', [input.timezone, user.id]);
    sendJson(ctx.res, 200, { timezone: input.timezone, today: todayIn(input.timezone, deps.now()) });
  }));

  // --- Integração ----------------------------------------------------------
  r.get('/api/integration', authed(async (ctx, user) => {
    const repos = await deps.pool.query<any>(
      `select r.id, r.full_name, r.private, r.html_url, r.is_demo, r.removed_at, r.installation_id,
              ur.enabled, ur.sync_status, ur.sync_error, ur.last_synced_at,
              i.account_login, i.suspended_at, i.deleted_at,
              (select count(*)::int from planner.tasks t where t.user_id = ur.user_id and t.repository_id = r.id) as task_count
         from planner.user_repositories ur
         join planner.repositories r on r.id = ur.repository_id
         left join planner.installations i on i.id = r.installation_id
        where ur.user_id = $1 order by r.full_name`,
      [user.id],
    );
    const installations = await deps.pool.query<any>(
      `select i.id, i.account_login, i.account_type, i.suspended_at, i.deleted_at
         from planner.user_installations ui join planner.installations i on i.id = ui.installation_id
        where ui.user_id = $1 order by i.account_login`,
      [user.id],
    );
    const deliveries = await deps.pool.query<any>(
      `select d.delivery_id, d.event, d.action, d.status, d.attempts, d.last_error, d.received_at, d.processed_at
         from planner.webhook_deliveries d
        where d.repository_id in (select repository_id from planner.user_repositories where user_id = $1)
           or d.installation_id in (select installation_id from planner.user_installations where user_id = $1)
        order by d.received_at desc limit 20`,
      [user.id],
    );
    const linked = user.isDemo ? false : !!(await deps.pool.query('select 1 from planner.github_user_tokens where user_id = $1', [user.id])).rowCount;
    sendJson(ctx.res, 200, {
      mode: user.isDemo ? 'demo' : 'github',
      configured: cfg.githubConfigured,
      missingConfig: cfg.missingGithubConfig,
      authenticated: linked,
      installUrl: cfg.githubConfigured ? '/auth/github/install' : null,
      manageUrl: cfg.githubConfigured ? `${cfg.github.webUrl}/settings/installations` : null,
      installations: installations.rows.map((i) => ({
        id: i.id, account: i.account_login, type: i.account_type, suspended: !!i.suspended_at, deleted: !!i.deleted_at,
      })),
      repositories: repos.rows.map((x) => ({
        id: x.id, fullName: x.full_name, private: x.private, htmlUrl: x.html_url, isDemo: x.is_demo,
        enabled: x.enabled, syncStatus: x.sync_status, syncError: x.sync_error, lastSyncedAt: x.last_synced_at,
        account: x.account_login, removed: !!x.removed_at, suspended: !!x.suspended_at, uninstalled: !!x.deleted_at,
        taskCount: x.task_count,
      })),
      deliveries: deliveries.rows.map((d) => ({
        id: d.delivery_id, event: d.event, action: d.action, status: d.status, attempts: d.attempts,
        error: d.last_error, receivedAt: d.received_at, processedAt: d.processed_at,
      })),
    });
  }));

  const requireGithubUser = (user: SessionUser) => {
    if (user.isDemo) throw new HttpError(409, 'O modo de demonstração não se conecta ao GitHub.', 'demo');
    if (!deps.github) throw new HttpError(503, 'Integração não configurada no servidor.', 'github_not_configured');
  };

  r.post('/api/integration/refresh', authed(async (ctx, user) => {
    requireGithubUser(user);
    sendJson(ctx.res, 200, await refreshUserAccess(deps, user));
  }));

  r.put('/api/integration/repositories/:id', authed(async (ctx, user) => {
    requireGithubUser(user);
    const { enabled } = parse(z.object({ enabled: z.boolean() }), await readJson(ctx.req));
    const id = Number(ctx.params.id);
    const up = await deps.pool.query(
      `update planner.user_repositories ur set enabled = $3
         from planner.repositories r
        where ur.repository_id = r.id and ur.user_id = $1 and ur.repository_id = $2 and r.removed_at is null and r.is_demo = false`,
      [user.id, id, enabled],
    );
    if (!up.rowCount) throw new HttpError(404, 'Repositório não autorizado para este usuário.');
    sendJson(ctx.res, 200, { ok: true });
  }));

  r.post('/api/integration/sync', authed(async (ctx, user) => {
    requireGithubUser(user);
    const body = parse(z.object({ repositoryId: z.number().int().optional() }), await readJson(ctx.req));
    const ids = body.repositoryId !== undefined
      ? [body.repositoryId]
      : (await deps.pool.query<{ repository_id: number }>(
          'select repository_id from planner.user_repositories where user_id = $1 and enabled', [user.id],
        )).rows.map((x) => x.repository_id);
    const results: any[] = [];
    // Primeiro recupera entregas de webhook pendentes/falhas, depois consulta a API.
    const redelivered = await reprocessPending(deps);
    for (const id of ids) {
      try {
        results.push({ repositoryId: id, ok: true, ...(await syncRepository(deps, user, id)) });
      } catch (e) {
        results.push({ repositoryId: id, ok: false, error: (e as Error).message });
      }
    }
    sendJson(ctx.res, 200, { results, webhooks: redelivered });
  }));

  r.post('/api/integration/reprocess', authed(async (ctx, user) => {
    requireGithubUser(user);
    sendJson(ctx.res, 200, await reprocessPending(deps));
  }));

  r.post('/api/integration/disconnect', authed(async (ctx, user) => {
    requireGithubUser(user);
    const token = await getUserToken(deps, user.id);
    let revoked = false;
    if (token && deps.github) revoked = await deps.github.revokeGrant(token);
    await deps.pool.tx(async (q) => {
      await q.query('delete from planner.github_user_tokens where user_id = $1', [user.id]);
      await q.query('delete from planner.user_installations where user_id = $1', [user.id]);
      await q.query('update planner.user_repositories set enabled = false where user_id = $1', [user.id]);
    });
    sendJson(ctx.res, 200, { ok: true, revoked });
  }));

  // --- OAuth (autenticação do usuário) e instalação (autorização de repositórios)
  r.get('/auth/github/login', async (ctx) => {
    if (!deps.github) throw new HttpError(503, 'Integração com o GitHub não configurada.');
    const state = randomToken(24);
    const { verifier, challenge } = pkcePair();
    appendSetCookie(ctx.res, cookie('planner_oauth', `${state}.${verifier}`, { maxAge: 600, secure: cfg.secureCookies, path: '/auth/github' }));
    redirect(ctx.res, deps.github.authorizeUrl({ redirectUri: callbackUrl, state, codeChallenge: challenge }));
  });

  r.get('/auth/github/install', async (ctx) => {
    if (!deps.github) throw new HttpError(503, 'Integração com o GitHub não configurada.');
    // O GitHub repassa "state" para a Setup URL/callback; se a App pedir OAuth durante a
    // instalação, validamos esse state normalmente (sem PKCE, que esse fluxo não usa).
    const state = randomToken(24);
    appendSetCookie(ctx.res, cookie('planner_oauth', `${state}.`, { maxAge: 1800, secure: cfg.secureCookies, path: '/auth/github' }));
    redirect(ctx.res, `${cfg.github.webUrl}/apps/${encodeURIComponent(cfg.github.appSlug)}/installations/new?state=${state}`);
  });

  // Callback da autorização do usuário. Também é a "Setup URL" após instalar a App
  // (nesse caso chega com installation_id e setup_action, e sem code se a App não pedir OAuth na instalação).
  r.get('/auth/github/callback', async (ctx) => {
    if (!deps.github) throw new HttpError(503, 'Integração com o GitHub não configurada.');
    const sp = ctx.url.searchParams;
    const code = sp.get('code');
    const setupAction = sp.get('setup_action');
    const clearOauth = cookie('planner_oauth', '', { maxAge: 0, secure: cfg.secureCookies, path: '/auth/github' });
    if (!code) {
      // Retorno da instalação sem código OAuth: atualiza o acesso se já houver sessão.
      const user = await currentUser(deps, ctx.req);
      if (user && !user.isDemo && setupAction) {
        try {
          await refreshUserAccess(deps, user);
        } catch (e) {
          deps.log.warn('falha ao atualizar acesso após instalação', { error: (e as Error).message });
        }
        return redirect(ctx.res, '/configuracoes?instalacao=ok');
      }
      return redirect(ctx.res, user ? '/configuracoes' : '/auth/github/login');
    }
    const saved = parseCookies(ctx.req).planner_oauth ?? '';
    const [savedState, verifier] = saved.split('.');
    const state = sp.get('state');
    if (!state || !savedState || state !== savedState) {
      appendSetCookie(ctx.res, clearOauth);
      return redirect(ctx.res, '/entrar?erro=state');
    }
    try {
      const token = await deps.github.exchangeCode(code, callbackUrl, verifier ?? '');
      const gh = await deps.github.request<any>('GET', '/user', { token: token.access_token });
      const allowed = cfg.allowedGithubLogins;
      if (allowed.length && !allowed.includes(String(gh.login).toLowerCase())) {
        deps.log.warn('login recusado: conta fora de ALLOWED_GITHUB_LOGINS');
        await deps.github.revokeGrant(token.access_token).catch(() => false);
        appendSetCookie(ctx.res, clearOauth);
        return redirect(ctx.res, '/entrar?erro=nao_autorizado');
      }
      const userId = await deps.pool.tx(async (q) => {
        const u = await q.query<{ id: string }>(
          `insert into planner.users(github_user_id, login, name, avatar_url, timezone)
           values ($1,$2,$3,$4,$5)
           on conflict (github_user_id) do update set login = excluded.login, name = excluded.name, avatar_url = excluded.avatar_url, updated_at = now()
           returning id`,
          [gh.id, gh.login, gh.name ?? null, gh.avatar_url ?? null, cfg.defaultTimezone],
        );
        await storeUserToken(deps, q, u.rows[0].id, token);
        return u.rows[0].id;
      });
      // Encerra uma sessão anterior (ex.: demonstração) antes de criar a nova.
      await destroySession(deps, ctx.req, ctx.res);
      await createSession(deps, ctx.res, userId);
      appendSetCookie(ctx.res, clearOauth);
      const user = (await deps.pool.query<any>('select id, login, name, avatar_url, timezone from planner.users where id = $1', [userId])).rows[0];
      try {
        await refreshUserAccess(deps, { id: user.id, login: user.login, name: user.name, avatarUrl: user.avatar_url, timezone: user.timezone, isDemo: false });
      } catch (e) {
        deps.log.warn('falha ao listar instalações do usuário', { error: (e as Error).message });
      }
      redirect(ctx.res, setupAction ? '/configuracoes?instalacao=ok' : '/');
    } catch (e) {
      deps.log.warn('falha no login com GitHub', { error: (e as Error).message });
      appendSetCookie(ctx.res, clearOauth);
      redirect(ctx.res, '/entrar?erro=github');
    }
  });

  // --- Webhook do GitHub ---------------------------------------------------
  r.post('/api/github/webhook', async (ctx) => {
    const raw = await readRawBody(ctx.req, 25 * 1024 * 1024);
    const result = await receiveWebhook(deps, ctx.req.headers, raw);
    const id = result.status === 202 && 'deliveryId' in result.body ? result.body.deliveryId : null;
    if (id && cfg.serverless) {
      // Serverless (Vercel): a função pode ser congelada após responder, então processa ANTES.
      // A entrega já foi gravada; se o processamento falhar, fica 'failed' e é reprocessada depois.
      await processDelivery(deps, id).catch((e) => deps.log.error('erro ao processar webhook', { error: (e as Error).message }));
      await reprocessPending(deps, 3).catch(() => undefined);
      sendJson(ctx.res, result.status, result.body);
      return;
    }
    sendJson(ctx.res, result.status, result.body);
    if (id) {
      setImmediate(() => {
        processDelivery(deps, id).catch((e) => deps.log.error('erro ao processar webhook', { error: (e as Error).message }));
      });
    }
  });

  // Vercel Cron (diário no plano Hobby): reprocessa entregas pendentes/falhas.
  r.get('/api/cron/reprocess', async (ctx) => {
    if (!cfg.cronSecret || ctx.req.headers.authorization !== `Bearer ${cfg.cronSecret}`) {
      throw new HttpError(401, 'Não autorizado');
    }
    sendJson(ctx.res, 200, await reprocessPending(deps));
  });

  r.get('/healthz', async (ctx) => {
    await deps.pool.query('select 1');
    sendJson(ctx.res, 200, { ok: true });
  });

  // --- Servidor --------------------------------------------------------------
  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      const m = r.match(req.method ?? 'GET', url.pathname);
      if (m) {
        await m.handler({ req, res, url, params: m.params });
        return;
      }
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Rota não encontrada');
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido');
      serveStatic(url.pathname, res);
    } catch (e) {
      if (res.headersSent) return;
      if (e instanceof HttpError) {
        sendJson(res, e.status, { error: e.message, code: e.code });
      } else {
        deps.log.error('erro inesperado', { path: url.pathname, error: (e as Error).message });
        sendJson(res, 500, { error: 'Erro interno do servidor.', code: 'internal' });
      }
    }
  };
  return handler;
}

function serveStatic(pathname: string, res: http.ServerResponse) {
  const safe = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  let file = path.join(PUBLIC_DIR, safe);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(PUBLIC_DIR, 'index.html'); // SPA: rotas do cliente
  }
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Front-end não compilado. Rode "npm run build".');
    return;
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}
