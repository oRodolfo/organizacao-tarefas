// Conexão com TLS (como no Supabase): sslmode=require e verify-full com CA.
// Pulado se o Postgres de teste não tiver TLS habilitado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool, parseConnectionString } from '../../src/server/db/pg.ts';
import { ADMIN_URL } from '../helpers/env.ts';

function withMode(mode: string): string {
  const u = new URL(ADMIN_URL);
  u.searchParams.set('sslmode', mode);
  return u.toString();
}

test('conecta com sslmode=require (TLS sem verificação de certificado, como o libpq)', async (t) => {
  const pool = new Pool(parseConnectionString(withMode('require'), 1));
  try {
    const r = await pool.query<{ ssl: boolean }>('select ssl from pg_stat_ssl where pid = pg_backend_pid()');
    assert.equal(r.rows[0].ssl, true);
  } catch (e) {
    if (/não aceita TLS/.test((e as Error).message)) return t.skip('Postgres de teste sem TLS');
    throw e;
  } finally {
    await pool.end();
  }
});

test('sslmode=verify-full rejeita certificado não confiável', async (t) => {
  const pool = new Pool(parseConnectionString(withMode('verify-full'), 1));
  try {
    await assert.rejects(pool.query('select 1'));
  } catch (e) {
    if (/não aceita TLS/.test((e as Error).message)) return t.skip('Postgres de teste sem TLS');
    throw e;
  } finally {
    await pool.end();
  }
});
