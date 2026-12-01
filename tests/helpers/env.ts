import crypto from 'node:crypto';
import { Pool, parseConnectionString } from '../../src/server/db/pg.ts';
import { readConfig } from '../../src/server/config.ts';
import { startServer } from '../../src/server/index.ts';
import { signWebhook } from '../../src/server/security.ts';
import { FakeGitHub } from './fake-github.ts';

export const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:devpass@127.0.0.1:54329/postgres?sslmode=disable';

export async function createTestDatabase(name: string): Promise<string> {
  const admin = new Pool(parseConnectionString(ADMIN_URL, 1));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${name}`;
  return u.toString();
}

export const WEBHOOK_SECRET = 'segredo-de-teste-webhook';
const ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

export async function startTestApp(databaseUrl: string, gh: FakeGitHub | null, extraEnv: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    PORT: '0',
    APP_URL: 'http://localhost:0',
    DATABASE_URL: databaseUrl,
    DEMO_MODE_ENABLED: 'true',
  };
  if (gh) {
    Object.assign(env, {
      GITHUB_APP_ID: '12345',
      GITHUB_APP_SLUG: 'planejador-teste',
      GITHUB_CLIENT_ID: 'Iv1.teste',
      GITHUB_CLIENT_SECRET: 'segredo-cliente',
      GITHUB_PRIVATE_KEY: gh.privateKeyPem,
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
      GITHUB_API_URL: gh.url,
      GITHUB_WEB_URL: gh.url,
    });
  }
  Object.assign(env, extraEnv);
  const app = await startServer({ config: readConfig(env), silent: true });
  const base = `http://127.0.0.1:${app.port}`;
  return { ...app, base };
}

/** Cliente HTTP com cookies, que imita o navegador da aplicação. */
export class Client {
  cookies = new Map<string, string>();
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  private cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async raw(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; redirect?: RequestRedirect } = {}) {
    const res = await fetch(this.base + path, {
      method,
      redirect: opts.redirect ?? 'manual',
      headers: {
        cookie: this.cookieHeader(),
        'x-requested-with': 'planner',
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const eq = pair.indexOf('=');
      const k = pair.slice(0, eq);
      const v = pair.slice(eq + 1);
      if (/Max-Age=0/.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return res;
  }
  async json<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await this.raw(method, path, { body });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  }
}

let deliverySeq = 0;
export async function sendWebhook(base: string, event: string, payload: unknown, opts: { deliveryId?: string; secret?: string } = {}) {
  const raw = JSON.stringify(payload);
  const deliveryId = opts.deliveryId ?? `entrega-${Date.now()}-${++deliverySeq}`;
  const res = await fetch(`${base}/api/github/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signWebhook(opts.secret ?? WEBHOOK_SECRET, raw),
    },
    body: raw,
  });
  return { status: res.status, data: (await res.json()) as any, deliveryId };
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor: tempo esgotado');
    await new Promise((r) => setTimeout(r, 50));
  }
}
