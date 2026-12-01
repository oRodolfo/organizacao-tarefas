import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Deps, SessionUser } from '../deps.ts';
import { appendSetCookie, cookie, HttpError, parseCookies } from '../http.ts';
import { randomToken, sha256 } from '../security.ts';

export const SESSION_COOKIE = 'planner_sid';
const SESSION_DAYS = 30;

export async function createSession(deps: Deps, res: ServerResponse, userId: string) {
  const token = randomToken(32);
  await deps.pool.query(
    `insert into planner.sessions(id_hash, user_id, expires_at) values ($1,$2, now() + interval '${SESSION_DAYS} days')`,
    [sha256(token), userId],
  );
  appendSetCookie(res, cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: deps.config.secureCookies }));
}

export async function destroySession(deps: Deps, req: IncomingMessage, res: ServerResponse) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await deps.pool.query('delete from planner.sessions where id_hash = $1', [sha256(token)]);
  appendSetCookie(res, cookie(SESSION_COOKIE, '', { maxAge: 0, secure: deps.config.secureCookies }));
}

export async function currentUser(deps: Deps, req: IncomingMessage): Promise<SessionUser | null> {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const r = await deps.pool.query<{ id: string; login: string; name: string | null; avatar_url: string | null; timezone: string; is_demo: boolean }>(
    `select u.id, u.login, u.name, u.avatar_url, u.timezone, u.is_demo
       from planner.sessions s join planner.users u on u.id = s.user_id
      where s.id_hash = $1 and s.expires_at > now()`,
    [sha256(token)],
  );
  const u = r.rows[0];
  if (!u) return null;
  return { id: u.id, login: u.login, name: u.name, avatarUrl: u.avatar_url, timezone: u.timezone, isDemo: u.is_demo };
}

export async function requireUser(deps: Deps, req: IncomingMessage): Promise<SessionUser> {
  const u = await currentUser(deps, req);
  if (!u) throw new HttpError(401, 'Sessão expirada. Entre novamente.', 'unauthenticated');
  return u;
}
