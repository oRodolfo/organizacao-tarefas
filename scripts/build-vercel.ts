// Gera .vercel/output (Build Output API v3) para publicar na Vercel:
//   static/         front-end compilado (public/)
//   functions/api.func/  servidor empacotado como uma única Vercel Function (Node.js)
//   config.json     rotas: arquivos estáticos → função (/api, /auth, /healthz) → SPA (index.html)
// Uso: node scripts/build-vercel.ts   (é o "Build Command" do projeto na Vercel)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, '.vercel/output');
const fnDir = path.join(out, 'functions/api.func');

// 1) Front-end
execFileSync(process.execPath, [path.join(root, 'scripts/build.ts')], { stdio: 'inherit' });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(fnDir, { recursive: true });
fs.cpSync(path.join(root, 'public'), path.join(out, 'static'), { recursive: true });

// 2) Servidor como função única
await esbuild.build({
  entryPoints: [path.join(root, 'src/server/vercel.ts')],
  outfile: path.join(fnDir, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  sourcemap: 'inline',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
fs.writeFileSync(
  path.join(fnDir, '.vc-config.json'),
  JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      // Sem helpers: o corpo bruto precisa chegar intacto para validar a assinatura do webhook.
      shouldAddHelpers: false,
      shouldAddSourcemapSupport: true,
      maxDuration: 60,
    },
    null,
    2,
  ),
);

// 3) Rotas e cabeçalhos
const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const config = {
  version: 3,
  routes: [
    { src: '^/(.*)$', headers: securityHeaders, continue: true },
    { src: '^/assets/(.*)$', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/index\\.html$', headers: { 'cache-control': 'no-cache' }, continue: true },
    { handle: 'filesystem' },
    { src: '^/(api|auth|healthz)(/.*)?$', dest: '/api' },
    { src: '^/(.*)$', dest: '/index.html', headers: { 'cache-control': 'no-cache' } },
  ],
  // Plano Hobby: no máximo 1 execução por dia. Reprocessa webhooks pendentes/falhos.
  crons: [{ path: '/api/cron/reprocess', schedule: '0 9 * * *' }],
};
fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify(config, null, 2));
console.log(`.vercel/output gerado (função ${(fs.statSync(path.join(fnDir, 'index.mjs')).size / 1024).toFixed(0)} KB)`);
