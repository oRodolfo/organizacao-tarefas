import type { AppConfig } from './config.ts';
import type { Pool } from './db/pg.ts';
import type { GitHubClient } from './github/client.ts';

export interface Logger {
  info(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  error(msg: string, extra?: Record<string, unknown>): void;
}

/** Logger que nunca imprime valores sensíveis: apenas mensagens e campos escolhidos. */
export function createLogger(silent = false): Logger {
  const out = (level: string, msg: string, extra?: Record<string, unknown>) => {
    if (silent) return;
    const line = { t: new Date().toISOString(), level, msg, ...(extra ?? {}) };
    (level === 'error' ? console.error : console.log)(JSON.stringify(line));
  };
  return {
    info: (m, e) => out('info', m, e),
    warn: (m, e) => out('warn', m, e),
    error: (m, e) => out('error', m, e),
  };
}

export interface Deps {
  pool: Pool;
  config: AppConfig;
  github: GitHubClient | null;
  log: Logger;
  now: () => Date;
}

export interface SessionUser {
  id: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  timezone: string;
  isDemo: boolean;
}
