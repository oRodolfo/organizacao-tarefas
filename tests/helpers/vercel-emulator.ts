// Emulador mínimo da Vercel para testar o .vercel/output localmente:
// aplica as rotas do config.json (cabeçalhos, filesystem, rewrites) e chama a função empacotada
// com req/res do Node (sem helpers), como o launcher "Nodejs" da Vercel.
// Uso: VERCEL=1 DATABASE_URL=... node tests/helpers/vercel-emulator.ts [porta]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.join(root, '.vercel/output');
const config = JSON.parse(fs.readFileSync(path.join(out, 'config.json'), 'utf8'));
const fn = (await import(pathToFileURL(path.join(out, 'functions/api.func/index.mjs')).href)).default;
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function staticFile(p: string): string | null {
  const f = path.join(out, 'static', path.normalize(p));
  return f.startsWith(path.join(out, 'static')) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let dest: string | null = null;
  let phaseFs = false;
  for (const r of config.routes) {
    if (r.handle === 'filesystem') {
      phaseFs = true;
      const f = staticFile(url.pathname === '/' ? '/index.html' : url.pathname);
      if (f) dest = url.pathname === '/' ? '/index.html' : url.pathname;
      if (dest) break;
      continue;
    }
    if (!new RegExp(r.src).test(url.pathname)) continue;
    for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v as string);
    if (r.dest) {
      dest = r.dest;
      if (phaseFs) break;
    }
    if (!r.continue && r.dest) break;
  }
  if (dest === '/api') {
    // A Vercel entrega à função a URL ORIGINAL (o rewrite não altera req.url).
    await fn(req, res);
    return;
  }
  const f = dest ? staticFile(dest) : null;
  if (!f) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const port = Number(process.argv[2] ?? process.env.PORT ?? 3200);
server.listen(port, () => console.log(`emulador Vercel em http://localhost:${port}`));
