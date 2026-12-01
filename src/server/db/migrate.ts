import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from './pg.ts';

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../../supabase/migrations');

/** Aplica, em ordem, as migrações de supabase/migrations ainda não aplicadas. */
export async function migrate(pool: Pool, log: (m: string) => void = () => undefined): Promise<string[]> {
  await pool.simpleQuery(`
    create schema if not exists planner;
    create table if not exists planner.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );`);
  const done = new Set(
    (await pool.query<{ name: string }>('select name from planner.schema_migrations')).rows.map((r) => r.name),
  );
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    // Uma mensagem de consulta simples com vários comandos roda numa única
    // transação implícita: ou a migração inteira é aplicada, ou nada é.
    await pool.simpleQuery(
      `${sql}\n;insert into planner.schema_migrations(name) values ('${f.replace(/'/g, "''")}');`,
    );
    log(`migração aplicada: ${f}`);
    applied.push(f);
  }
  return applied;
}
