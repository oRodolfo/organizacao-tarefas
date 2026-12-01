import { loadEnvFile } from '../src/server/config.ts';
import { Pool, parseConnectionString } from '../src/server/db/pg.ts';
import { migrate } from '../src/server/db/migrate.ts';

loadEnvFile();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Defina DATABASE_URL (veja .env.example).');
  process.exit(1);
}
const pool = new Pool(parseConnectionString(url, 1));
try {
  const applied = await migrate(pool, console.log);
  console.log(applied.length ? `${applied.length} migração(ões) aplicada(s).` : 'Banco já está atualizado.');
} catch (e) {
  console.error(`Falha na migração: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
