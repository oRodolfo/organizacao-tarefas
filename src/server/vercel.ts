// Entrada da aplicação como Vercel Function (Node.js).
// O scripts/build-vercel.ts empacota este arquivo em .vercel/output/functions/api.func/index.mjs.
// Diferenças em relação ao servidor local (src/server/index.ts):
//  - não roda migrações ao iniciar (rode `npm run db:migrate` uma vez);
//  - não usa timers: webhooks são processados antes da resposta e há um Cron diário;
//  - pool pequeno, pois cada instância da função abre suas próprias conexões.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readConfig } from './config.ts';
import { Pool, parseConnectionString } from './db/pg.ts';
import { createApp } from './app.ts';
import { createLogger, type Deps } from './deps.ts';
import { buildGithub } from './github/factory.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
let handler: Handler | null = null;

function init(): Handler {
  const config = readConfig({ ...process.env, SERVERLESS: 'true' });
  if (!config.databaseUrl) {
    return async (_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'DATABASE_URL não configurada na Vercel.' }));
    };
  }
  const pool = new Pool(parseConnectionString(config.databaseUrl, Number(process.env.DB_POOL_MAX ?? 2)));
  const deps: Deps = { pool, config, github: buildGithub(config), log: createLogger(), now: () => new Date() };
  return createApp(deps);
}

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse) {
  handler ??= init();
  await handler(req, res);
}
