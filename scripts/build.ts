// Build do front-end: esbuild (React/TS) + Tailwind CSS v4 (API `compile` do pacote tailwindcss).
// Uso: node scripts/build.ts [--watch]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { compile } from 'tailwindcss';

const root = path.resolve(import.meta.dirname, '..');
const clientDir = path.join(root, 'src/client');
const publicDir = path.join(root, 'public');
const assetsDir = path.join(publicDir, 'assets');
const require = createRequire(import.meta.url);
const watch = process.argv.includes('--watch');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

async function buildCss(): Promise<string> {
  const entry = path.join(clientDir, 'styles.css');
  const compiler = await compile(fs.readFileSync(entry, 'utf8'), {
    base: clientDir,
    async loadStylesheet(id: string, base: string) {
      const file = id === 'tailwindcss' ? require.resolve('tailwindcss/index.css') : path.resolve(base, id);
      return { path: file, base: path.dirname(file), content: fs.readFileSync(file, 'utf8') };
    },
    async loadModule() {
      throw new Error('Plugins JS não são usados neste projeto');
    },
  });
  const candidates = new Set<string>();
  for (const f of walk(clientDir).filter((f) => /\.(tsx?|html)$/.test(f))) {
    for (const token of fs.readFileSync(f, 'utf8').split(/[\s"'`{}<>]+/)) {
      if (token && token.length < 120) candidates.add(token);
    }
  }
  return compiler.build([...candidates]);
}

function hashName(name: string, content: string | Uint8Array, ext: string) {
  return `${name}-${crypto.createHash('sha256').update(content).digest('hex').slice(0, 10)}${ext}`;
}

async function buildOnce() {
  const t0 = Date.now();
  const result = await esbuild.build({
    entryPoints: [path.join(clientDir, 'main.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    target: ['es2022'],
    jsx: 'automatic',
    minify: !watch,
    sourcemap: watch ? 'inline' : false,
    define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
    logLevel: 'warning',
  });
  const js = result.outputFiles[0].contents;
  const css = await buildCss();
  fs.rmSync(assetsDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const jsName = hashName('app', js, '.js');
  const cssName = hashName('app', css, '.css');
  fs.writeFileSync(path.join(assetsDir, jsName), js);
  fs.writeFileSync(path.join(assetsDir, cssName), css);
  const html = fs
    .readFileSync(path.join(clientDir, 'index.html'), 'utf8')
    .replace('%CSS%', `/assets/${cssName}`)
    .replace('%JS%', `/assets/${jsName}`);
  fs.writeFileSync(path.join(publicDir, 'index.html'), html);
  fs.copyFileSync(path.join(clientDir, 'favicon.svg'), path.join(publicDir, 'favicon.svg'));
  console.log(`build ok em ${Date.now() - t0} ms → ${jsName} (${(js.length / 1024).toFixed(0)} KB), ${cssName} (${(css.length / 1024).toFixed(0)} KB)`);
}

await buildOnce();
if (watch) {
  let timer: NodeJS.Timeout | null = null;
  fs.watch(path.join(root, 'src'), { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => buildOnce().catch((e) => console.error(e.message)), 150);
  });
  console.log('observando alterações em src/ ...');
}
