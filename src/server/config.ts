import fs from 'node:fs';
import path from 'node:path';

/** Carrega .env (KEY=VALUE) sem sobrescrever variáveis já definidas. */
export function loadEnvFile(file = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value.replace(/\\n/g, '\n');
  }
}

export interface AppConfig {
  port: number;
  appUrl: string;
  databaseUrl: string;
  demoEnabled: boolean;
  defaultTimezone: string;
  secureCookies: boolean;
  github: {
    appId: string;
    appSlug: string;
    clientId: string;
    clientSecret: string;
    privateKey: string;
    webhookSecret: string;
    apiUrl: string;
    webUrl: string;
  };
  tokenEncryptionKey: Buffer | null;
  /** Logins do GitHub autorizados a entrar (vazio = qualquer conta). */
  allowedGithubLogins: string[];
  /** Segredo enviado pelo Vercel Cron (Authorization: Bearer ...). */
  cronSecret: string;
  /** true na Vercel: processa webhooks antes de responder e não usa timers. */
  serverless: boolean;
  /** Nomes (nunca valores) das variáveis que faltam para a integração com o GitHub. */
  missingGithubConfig: string[];
  githubConfigured: boolean;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const vercelUrl = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined;
  const appUrl = (env.APP_URL || vercelUrl || `http://localhost:${env.PORT ?? 3000}`).replace(/\/$/, '');
  let privateKey = env.GITHUB_PRIVATE_KEY ?? '';
  if (!privateKey && env.GITHUB_PRIVATE_KEY_PATH) {
    try {
      privateKey = fs.readFileSync(env.GITHUB_PRIVATE_KEY_PATH, 'utf8');
    } catch {
      privateKey = '';
    }
  }
  // Na Vercel a chave é colada na variável; aceita quebras reais ou "\n" escapados.
  privateKey = privateKey.replace(/\\n/g, '\n').trim();
  if (privateKey) privateKey += '\n';
  const github = {
    appId: env.GITHUB_APP_ID ?? '',
    appSlug: env.GITHUB_APP_SLUG ?? '',
    clientId: env.GITHUB_CLIENT_ID ?? '',
    clientSecret: env.GITHUB_CLIENT_SECRET ?? '',
    privateKey,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET ?? '',
    apiUrl: (env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, ''),
    webUrl: (env.GITHUB_WEB_URL ?? 'https://github.com').replace(/\/$/, ''),
  };
  let tokenEncryptionKey: Buffer | null = null;
  if (env.TOKEN_ENCRYPTION_KEY) {
    const k = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
    if (k.length === 32) tokenEncryptionKey = k;
  }
  const missing: string[] = [];
  if (!github.appId) missing.push('GITHUB_APP_ID');
  if (!github.appSlug) missing.push('GITHUB_APP_SLUG');
  if (!github.clientId) missing.push('GITHUB_CLIENT_ID');
  if (!github.clientSecret) missing.push('GITHUB_CLIENT_SECRET');
  if (!github.privateKey) missing.push('GITHUB_PRIVATE_KEY ou GITHUB_PRIVATE_KEY_PATH');
  if (!github.webhookSecret) missing.push('GITHUB_WEBHOOK_SECRET');
  if (!tokenEncryptionKey) missing.push('TOKEN_ENCRYPTION_KEY (32 bytes em base64)');

  return {
    port: Number(env.PORT ?? 3000),
    appUrl,
    databaseUrl: env.DATABASE_URL ?? '',
    demoEnabled: (env.DEMO_MODE_ENABLED ?? 'true') !== 'false',
    defaultTimezone: env.DEFAULT_TIMEZONE ?? 'America/Sao_Paulo',
    secureCookies: appUrl.startsWith('https://'),
    github,
    tokenEncryptionKey,
    allowedGithubLogins: (env.ALLOWED_GITHUB_LOGINS ?? '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
    cronSecret: env.CRON_SECRET ?? '',
    serverless: !!env.VERCEL || env.SERVERLESS === 'true',
    missingGithubConfig: missing,
    githubConfigured: missing.length === 0,
  };
}
