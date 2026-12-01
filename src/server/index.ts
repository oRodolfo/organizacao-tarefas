import http from 'node:http';
import { loadEnvFile, readConfig, type AppConfig } from './config.ts';
import { Pool, parseConnectionString } from './db/pg.ts';
import { migrate } from './db/migrate.ts';
import { buildGithub } from './github/factory.ts';
import { createApp } from './app.ts';
import { createLogger, type Deps } from './deps.ts';
import { reprocessPending } from './services/webhooks.ts';

export async function startServer(opts: { config?: AppConfig; silent?: boolean; fetchImpl?: typeof fetch; autoMigrate?: boolean } = {}) {
  const config = opts.config ?? readConfig();
  const log = createLogger(opts.silent);
  if (!config.databaseUrl) throw new Error('Defina DATABASE_URL (veja .env.example).');
  const pool = new Pool(parseConnectionString(config.databaseUrl, 8));
  if (opts.autoMigrate ?? true) await migrate(pool, (m) => log.info(m));
  const deps: Deps = { pool, config, github: buildGithub(config, opts.fetchImpl), log, now: () => new Date() };
  const server = http.createServer(createApp(deps));
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;

  // Recupera entregas de webhook que ficaram pendentes (ex.: servidor reiniciado no meio do processamento).
  const timer = setInterval(() => {
    reprocessPending(deps).catch((e) => log.error('reprocessamento falhou', { error: (e as Error).message }));
  }, 60_000);
  timer.unref();
  reprocessPending(deps).catch(() => undefined);

  log.info('servidor iniciado', {
    url: config.appUrl,
    port,
    github: config.githubConfigured ? 'configurado' : `pendente (${config.missingGithubConfig.length} variáveis)`,
    demo: config.demoEnabled,
  });
  return {
    port,
    deps,
    close: async () => {
      clearInterval(timer);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections?.();
      await pool.end();
    },
  };
}

if (import.meta.main) {
  loadEnvFile();
  startServer().catch((e) => {
    console.error(`Falha ao iniciar: ${(e as Error).message}`);
    process.exit(1);
  });
}
