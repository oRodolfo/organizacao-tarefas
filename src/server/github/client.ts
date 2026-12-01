// Cliente mínimo da API REST do GitHub (substitui o Octokit neste ambiente).
// Trata: autenticação como App (JWT) e como instalação, paginação via Link,
// limites de taxa (primário e secundário) e falhas temporárias com retry.
import { createAppJwt } from '../security.ts';

export class GitHubApiError extends Error {
  status: number;
  rateLimited: boolean;
  resetAt: string | null;
  constructor(status: number, message: string, opts: { rateLimited?: boolean; resetAt?: string | null } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.rateLimited = !!opts.rateLimited;
    this.resetAt = opts.resetAt ?? null;
  }
}

export interface GitHubClientOptions {
  apiUrl: string;
  webUrl: string;
  appId: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  /** Espera máxima aceitável (ms) antes de repetir após limite de taxa. */
  maxRateLimitWaitMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface RequestOptions {
  token?: string;
  auth?: 'app' | 'token';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
}

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (m) return m[1];
  }
  return null;
}

export class GitHubClient {
  private opts: Required<Omit<GitHubClientOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  private installationTokens = new Map<number, { token: string; expiresAt: number }>();

  constructor(opts: GitHubClientOptions) {
    this.opts = {
      maxRateLimitWaitMs: 60_000,
      retries: 3,
      sleep: sleepDefault,
      ...opts,
      fetchImpl: opts.fetchImpl ?? fetch,
    };
  }

  get webUrl() {
    return this.opts.webUrl;
  }

  private headers(o: RequestOptions): Record<string, string> {
    const h: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'organizacao-tarefas',
    };
    if (o.auth === 'app') h.authorization = `Bearer ${createAppJwt(this.opts.appId, this.opts.privateKey)}`;
    else if (o.token) h.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) h['content-type'] = 'application/json';
    return h;
  }

  /** Requisição com retries para 5xx/erros de rede e espera em limites de taxa curtos. */
  async raw(method: string, urlOrPath: string, o: RequestOptions = {}): Promise<{ status: number; data: any; headers: Headers }> {
    let url = urlOrPath.startsWith('http') ? urlOrPath : this.opts.apiUrl + urlOrPath;
    if (o.query) {
      const u = new URL(url);
      for (const [k, v] of Object.entries(o.query)) if (v !== undefined) u.searchParams.set(k, String(v));
      url = u.toString();
    }
    let attempt = 0;
    let rateWaited = false;
    for (;;) {
      let res: Response;
      try {
        res = await this.opts.fetchImpl(url, {
          method,
          headers: this.headers(o),
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        if (attempt++ < this.opts.retries) {
          await this.opts.sleep(300 * 2 ** attempt);
          continue;
        }
        throw new GitHubApiError(0, `Falha de rede ao acessar o GitHub: ${(e as Error).message}`);
      }
      const text = await res.text();
      let data: any = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (res.ok) return { status: res.status, data, headers: res.headers };

      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      const retryAfter = res.headers.get('retry-after');
      const isRate = res.status === 429 || (res.status === 403 && (remaining === '0' || !!retryAfter));
      if (isRate) {
        const waitMs = retryAfter
          ? Number(retryAfter) * 1000
          : reset
            ? Math.max(0, Number(reset) * 1000 - Date.now()) + 1000
            : 60_000;
        const resetAt = new Date(Date.now() + waitMs).toISOString();
        if (!rateWaited && waitMs <= this.opts.maxRateLimitWaitMs) {
          rateWaited = true;
          await this.opts.sleep(waitMs);
          continue;
        }
        throw new GitHubApiError(res.status, `Limite de requisições do GitHub atingido. Tente novamente após ${resetAt}.`, {
          rateLimited: true,
          resetAt,
        });
      }
      if (res.status >= 500 && attempt++ < this.opts.retries) {
        await this.opts.sleep(300 * 2 ** attempt);
        continue;
      }
      const message = (data && typeof data === 'object' && data.message) || `HTTP ${res.status}`;
      throw new GitHubApiError(res.status, `GitHub respondeu ${res.status}: ${message}`);
    }
  }

  async request<T = any>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    return (await this.raw(method, path, o)).data as T;
  }

  /** Percorre todas as páginas (Link rel="next") até `maxPages`. */
  async paginate<T = any>(path: string, o: RequestOptions & { maxPages?: number; itemsKey?: string } = {}): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = path;
    let page = 0;
    let first = true;
    const maxPages = o.maxPages ?? 10;
    while (url && page < maxPages) {
      const r: { data: any; headers: Headers } = await this.raw('GET', url, { ...o, query: first ? { per_page: 100, ...o.query } : undefined });
      first = false;
      const items = o.itemsKey ? r.data[o.itemsKey] : r.data;
      out.push(...(items as T[]));
      url = nextLink(r.headers.get('link'));
      page++;
    }
    return out;
  }

  // --- App / instalação ---------------------------------------------------
  async installationToken(installationId: number): Promise<string> {
    const cached = this.installationTokens.get(installationId);
    if (cached && cached.expiresAt - 5 * 60_000 > Date.now()) return cached.token;
    const data = await this.request<{ token: string; expires_at: string }>(
      'POST',
      `/app/installations/${installationId}/access_tokens`,
      { auth: 'app' },
    );
    this.installationTokens.set(installationId, { token: data.token, expiresAt: Date.parse(data.expires_at) });
    return data.token;
  }

  forgetInstallationToken(installationId: number) {
    this.installationTokens.delete(installationId);
  }

  // --- OAuth do usuário (GitHub App user access token) --------------------
  authorizeUrl(params: { redirectUri: string; state: string; codeChallenge: string }): string {
    const u = new URL(this.opts.webUrl + '/login/oauth/authorize');
    u.searchParams.set('client_id', this.opts.clientId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('allow_signup', 'false');
    return u.toString();
  }

  private async tokenRequest(body: Record<string, string>): Promise<UserTokenResponse> {
    const res = await this.opts.fetchImpl(this.opts.webUrl + '/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'organizacao-tarefas' },
      body: JSON.stringify({ client_id: this.opts.clientId, client_secret: this.opts.clientSecret, ...body }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || data.error || !data.access_token) {
      throw new GitHubApiError(res.status || 400, `Falha ao obter token do GitHub: ${data.error_description ?? data.error ?? res.status}`);
    }
    return data as UserTokenResponse;
  }

  exchangeCode(code: string, redirectUri: string, codeVerifier: string) {
    return this.tokenRequest(codeVerifier ? { code, redirect_uri: redirectUri, code_verifier: codeVerifier } : { code, redirect_uri: redirectUri });
  }

  refreshUserToken(refreshToken: string) {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Revoga a autorização do usuário para a App (best-effort). */
  async revokeGrant(accessToken: string): Promise<boolean> {
    const basic = Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString('base64');
    const res = await this.opts
      .fetchImpl(`${this.opts.apiUrl}/applications/${this.opts.clientId}/grant`, {
        method: 'DELETE',
        headers: {
          authorization: `Basic ${basic}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': 'organizacao-tarefas',
        },
        body: JSON.stringify({ access_token: accessToken }),
        signal: AbortSignal.timeout(20_000),
      })
      .catch(() => null);
    return !!res && (res.status === 204 || res.status === 404);
  }

  // --- GraphQL (vínculos informados pela API) -----------------------------
  /** Issues que o PR vai fechar segundo o próprio GitHub (closingIssuesReferences). */
  async closingIssues(token: string, owner: string, repo: string, number: number): Promise<{ owner: string; repo: string; number: number }[]> {
    const query = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){closingIssuesReferences(first:20){nodes{number repository{name owner{login}}}}}}}`;
    const data = await this.request<any>('POST', '/graphql', { token, body: { query, variables: { owner, repo, number } } });
    if (data?.errors?.length) throw new GitHubApiError(400, `GraphQL: ${data.errors[0].message}`);
    const nodes = data?.data?.repository?.pullRequest?.closingIssuesReferences?.nodes ?? [];
    return nodes.map((n: any) => ({ owner: n.repository.owner.login, repo: n.repository.name, number: n.number }));
  }
}

export interface UserTokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  token_type: string;
}
