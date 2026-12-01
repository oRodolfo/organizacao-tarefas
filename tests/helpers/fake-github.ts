// Servidor GitHub FALSO para testes de integração (API REST + OAuth + GraphQL mínimo).
// Não representa validação contra o GitHub real.
import http from 'node:http';
import crypto from 'node:crypto';

export interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  updated_at: string;
  pull_request?: unknown;
}

export interface FakeRepo {
  id: number;
  owner: string;
  name: string;
  installationId: number;
  issues: FakeIssue[];
  pulls: any[];
  closingRefs: Record<number, { owner: string; repo: string; number: number }[]>;
}

export class FakeGitHub {
  server: http.Server;
  url = '';
  repos: FakeRepo[] = [];
  user = { id: 9001, login: 'dev-teste', name: 'Dev Teste', avatar_url: null as string | null };
  publicKey: crypto.KeyObject;
  privateKeyPem: string;
  requests: { method: string; path: string; auth: string | undefined }[] = [];
  /** Falhas programadas: próximas N respostas para um caminho (regex) com status. */
  failures: { re: RegExp; status: number; times: number; headers?: Record<string, string> }[] = [];
  perPage = 2;
  issuedCodes = new Set<string>();

  constructor() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.publicKey = publicKey;
    this.privateKeyPem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    this.server = http.createServer((req, res) => this.handle(req, res).catch((e) => {
      res.writeHead(500);
      res.end(String(e));
    }));
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    const a = this.server.address() as any;
    this.url = `http://127.0.0.1:${a.port}`;
    return this;
  }

  async stop() {
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  repo(fullName: string) {
    const r = this.repos.find((x) => `${x.owner}/${x.name}` === fullName);
    if (!r) throw new Error('repo ' + fullName);
    return r;
  }

  private verifyAppJwt(auth: string | undefined): boolean {
    if (!auth?.startsWith('Bearer ')) return false;
    const [h, p, s] = auth.slice(7).split('.');
    if (!s) return false;
    return crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), this.publicKey, Buffer.from(s, 'base64url'));
  }

  private send(res: http.ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(data === undefined ? '' : JSON.stringify(data));
  }

  private paginate(res: http.ServerResponse, url: URL, items: unknown[], wrap?: string) {
    const page = Number(url.searchParams.get('page') ?? 1);
    const per = this.perPage;
    const slice = items.slice((page - 1) * per, page * per);
    const headers: Record<string, string> = {};
    if (page * per < items.length) {
      const next = new URL(url);
      next.searchParams.set('page', String(page + 1));
      headers.link = `<${this.url}${next.pathname}${next.search}>; rel="next"`;
    }
    this.send(res, 200, wrap ? { total_count: items.length, [wrap]: slice } : slice, headers);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', this.url);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const auth = req.headers.authorization;
    this.requests.push({ method: req.method ?? '', path: url.pathname, auth });

    const f = this.failures.find((x) => x.times > 0 && x.re.test(`${req.method} ${url.pathname}`));
    if (f) {
      f.times--;
      return this.send(res, f.status, { message: 'falha simulada' }, f.headers);
    }

    const p = url.pathname;
    let m: RegExpExecArray | null;
    if (req.method === 'POST' && p === '/login/oauth/access_token') {
      if (!this.issuedCodes.has(body.code)) return this.send(res, 200, { error: 'bad_verification_code' });
      return this.send(res, 200, { access_token: 'ghu_fake_user_token', expires_in: 28800, refresh_token: 'ghr_fake', refresh_token_expires_in: 15897600, token_type: 'bearer', scope: '' });
    }
    if (req.method === 'POST' && (m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(p))) {
      if (!this.verifyAppJwt(auth)) return this.send(res, 401, { message: 'JWT inválido' });
      return this.send(res, 201, { token: `ghs_inst_${m[1]}`, expires_at: new Date(Date.now() + 3600_000).toISOString() });
    }
    if (p === '/user') return this.send(res, 200, this.user);
    if (p === '/user/installations') {
      const ids = [...new Set(this.repos.map((r) => r.installationId))];
      return this.paginate(res, url, ids.map((id) => ({ id, account: { login: this.user.login, type: 'User' }, repository_selection: 'selected' })), 'installations');
    }
    if ((m = /^\/user\/installations\/(\d+)\/repositories$/.exec(p))) {
      const repos = this.repos.filter((r) => r.installationId === Number(m![1])).map((r) => ({
        id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, private: false, html_url: `https://github.com/${r.owner}/${r.name}`,
      }));
      return this.paginate(res, url, repos, 'repositories');
    }
    if ((m = /^\/repos\/([^/]+)\/([^/]+)\/issues$/.exec(p))) {
      const r = this.repo(`${m[1]}/${m[2]}`);
      const state = url.searchParams.get('state') ?? 'open';
      const since = url.searchParams.get('since');
      const items = r.issues
        .filter((i) => state === 'all' || i.state === state)
        .filter((i) => !since || i.updated_at >= since)
        .map((i) => ({ ...i, html_url: `https://github.com/${r.owner}/${r.name}/issues/${i.number}`, node_id: `I_${i.number}` }));
      return this.paginate(res, url, items);
    }
    if ((m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/.exec(p))) {
      const r = this.repo(`${m[1]}/${m[2]}`);
      const issue = r.issues.find((i) => i.number === Number(m![3]));
      if (!issue) return this.send(res, 404, { message: 'Not Found' });
      if (req.method === 'PATCH') {
        if (body.state) issue.state = body.state;
        issue.updated_at = new Date().toISOString();
      }
      return this.send(res, 200, { ...issue, html_url: `https://github.com/${r.owner}/${r.name}/issues/${issue.number}` });
    }
    if ((m = /^\/repos\/([^/]+)\/([^/]+)\/pulls$/.exec(p))) {
      return this.send(res, 200, this.repo(`${m[1]}/${m[2]}`).pulls);
    }
    if (p === '/graphql') {
      const v = body.variables;
      const r = this.repo(`${v.owner}/${v.repo}`);
      const nodes = (r.closingRefs[v.number] ?? []).map((x) => ({ number: x.number, repository: { name: x.repo, owner: { login: x.owner } } }));
      return this.send(res, 200, { data: { repository: { pullRequest: { closingIssuesReferences: { nodes } } } } });
    }
    if ((m = /^\/applications\/([^/]+)\/grant$/.exec(p)) && req.method === 'DELETE') {
      return this.send(res, 204, undefined);
    }
    return this.send(res, 404, { message: `rota falsa inexistente: ${req.method} ${p}` });
  }
}
