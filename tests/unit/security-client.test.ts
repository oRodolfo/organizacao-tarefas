import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAppJwt, decryptSecret, encryptSecret, verifyWebhookSignature } from '../../src/server/security.ts';
import { GitHubClient, GitHubApiError } from '../../src/server/github/client.ts';
import { parseValue, serializeParam, parseConnectionString } from '../../src/server/db/pg.ts';
import { readConfig } from '../../src/server/config.ts';

test('assinatura de webhook: vetor de teste da documentação do GitHub', () => {
  const secret = "It's a Secret to Everybody";
  const body = Buffer.from('Hello, World!');
  const sig = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
  assert.equal(verifyWebhookSignature(secret, body, sig), true);
  assert.equal(verifyWebhookSignature(secret, Buffer.from('Hello, World!\n'), sig), false, 'corpo alterado');
  assert.equal(verifyWebhookSignature(secret, body, sig.replace('sha256=', 'sha1=')), false);
  assert.equal(verifyWebhookSignature(secret, body, undefined), false);
  assert.equal(verifyWebhookSignature('', body, sig), false);
});

test('tokens são criptografados com AES-GCM e adulteração é detectada', () => {
  const key = crypto.randomBytes(32);
  const enc = encryptSecret(key, 'ghu_segredo');
  assert.ok(!enc.includes('ghu_segredo'));
  assert.equal(decryptSecret(key, enc), 'ghu_segredo');
  const parts = enc.split('.');
  parts[3] = Buffer.from('outro').toString('base64url');
  assert.throws(() => decryptSecret(key, parts.join('.')));
  assert.throws(() => decryptSecret(crypto.randomBytes(32), enc));
});

test('JWT da App é RS256 e expira em menos de 10 minutos', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwt = createAppJwt('123', privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(), 1_000_000);
  const [h, p, s] = jwt.split('.');
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')));
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  assert.equal(payload.iss, '123');
  assert.ok(payload.exp - payload.iat <= 600);
});

function fakeFetch(responses: (() => Response)[], calls: string[]) {
  return (async (url: string | URL) => {
    calls.push(String(url));
    const next = responses.shift();
    if (!next) throw new Error('sem resposta');
    return next();
  }) as unknown as typeof fetch;
}

const baseOpts = { apiUrl: 'https://api.test', webUrl: 'https://gh.test', appId: '1', privateKey: '', clientId: 'c', clientSecret: 's', sleep: async () => undefined };

test('cliente GitHub: paginação via Link', async () => {
  const calls: string[] = [];
  const client = new GitHubClient({
    ...baseOpts,
    fetchImpl: fakeFetch([
      () => new Response(JSON.stringify([1, 2]), { headers: { link: '<https://api.test/x?page=2>; rel="next", <https://api.test/x?page=3>; rel="last"' } }),
      () => new Response(JSON.stringify([3, 4]), { headers: { link: '<https://api.test/x?page=3>; rel="next"' } }),
      () => new Response(JSON.stringify([5])),
    ], calls),
  });
  assert.deepEqual(await client.paginate('/x', { token: 't' }), [1, 2, 3, 4, 5]);
  assert.equal(calls.length, 3);
  assert.match(calls[0], /per_page=100/);
});

test('cliente GitHub: repete em 5xx e erro de rede; desiste com erro claro', async () => {
  const calls: string[] = [];
  const ok = new GitHubClient({
    ...baseOpts,
    fetchImpl: fakeFetch([
      () => { throw new TypeError('fetch failed'); },
      () => new Response('{}', { status: 503 }),
      () => new Response(JSON.stringify({ ok: true })),
    ], calls),
  });
  assert.deepEqual(await ok.request('GET', '/y', { token: 't' }), { ok: true });
  const bad = new GitHubClient({ ...baseOpts, retries: 1, fetchImpl: fakeFetch([() => new Response('{}', { status: 500 }), () => new Response(JSON.stringify({ message: 'boom' }), { status: 500 })], []) });
  await assert.rejects(bad.request('GET', '/y', { token: 't' }), (e: GitHubApiError) => e.status === 500);
});

test('cliente GitHub: limite de taxa longo vira erro com horário de liberação', async () => {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const client = new GitHubClient({
    ...baseOpts,
    fetchImpl: fakeFetch([() => new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } })], []),
  });
  await assert.rejects(client.request('GET', '/z', { token: 't' }), (e: GitHubApiError) => e.rateLimited && !!e.resetAt);
  // 403 de permissão (sem cabeçalhos de limite) não é tratado como limite de taxa
  const perm = new GitHubClient({ ...baseOpts, fetchImpl: fakeFetch([() => new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), { status: 403 })], []) });
  await assert.rejects(perm.request('GET', '/z', { token: 't' }), (e: GitHubApiError) => !e.rateLimited && e.status === 403);
});

test('Postgres: serialização e conversão de tipos', () => {
  assert.equal(serializeParam(null), null);
  assert.equal(serializeParam(true), 'true');
  assert.equal(serializeParam([1, 'a"b']), '{"1","a\\"b"}');
  assert.equal(serializeParam({ a: 1 }), '{"a":1}');
  assert.equal(parseValue(16, 't'), true);
  assert.equal(parseValue(20, '42'), 42);
  assert.equal(parseValue(1082, '2026-12-01'), '2026-12-01');
  assert.equal(parseValue(1184, '2026-12-01 10:00:00.5-03'), '2026-12-01T13:00:00.500Z');
  assert.deepEqual(parseValue(3802, '{"x":[1]}'), { x: [1] });
  const cfg = parseConnectionString('postgresql://postgres.abc:p%40ss@aws-0-sa-east-1.pooler.supabase.com:5432/postgres?sslmode=require');
  assert.equal(cfg.password, 'p@ss');
  assert.equal(cfg.user, 'postgres.abc');
  assert.equal(cfg.sslmode, 'require');
});

test('configuração lista apenas NOMES de variáveis pendentes', () => {
  const cfg = readConfig({ DATABASE_URL: 'postgres://x', GITHUB_CLIENT_SECRET: 'segredo-que-nao-pode-vazar' });
  assert.equal(cfg.githubConfigured, false);
  assert.ok(cfg.missingGithubConfig.includes('GITHUB_APP_ID'));
  assert.ok(!JSON.stringify(cfg.missingGithubConfig).includes('segredo-que-nao-pode-vazar'));
});
