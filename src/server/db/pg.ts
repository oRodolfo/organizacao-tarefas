// Cliente mínimo do protocolo PostgreSQL (v3), sem dependências.
// Suporta: TLS (sslmode disable/prefer/require/verify-full), autenticação
// trust/cleartext/md5/SCRAM-SHA-256, consultas parametrizadas (protocolo
// estendido, statements sem nome — compatível com o pooler do Supabase),
// consultas simples (migrações) e um pool pequeno com transações.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import fs from 'node:fs';

export class PgError extends Error {
  code: string | undefined;
  detail: string | undefined;
  constraint: string | undefined;
  constructor(fields: Record<string, string>) {
    super(fields.M ?? 'Erro do PostgreSQL');
    this.name = 'PgError';
    this.code = fields.C;
    this.detail = fields.D;
    this.constraint = fields.n;
  }
}

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

type SslMode = 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';

export interface PgConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslmode: SslMode;
  sslRootCert?: string;
  max: number;
}

export function parseConnectionString(url: string, max = 5): PgConfig {
  const u = new URL(url);
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL deve começar com postgres:// ou postgresql://');
  }
  const sslmode = (u.searchParams.get('sslmode') ?? 'prefer') as SslMode;
  if (!['disable', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(sslmode)) {
    throw new Error(`sslmode inválido: ${sslmode}`);
  }
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres',
    sslmode,
    sslRootCert: u.searchParams.get('sslrootcert') ?? process.env.PGSSLROOTCERT ?? undefined,
    max,
  };
}

interface Message {
  type: string;
  body: Buffer;
}

// --- Serialização ---------------------------------------------------------
function cstr(s: string): Buffer {
  return Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
}
function int16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
}
function int32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
}
function msg(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type, 'ascii'), int32(body.length + 4), body]);
}

function pgArrayLiteral(values: unknown[]): string {
  return (
    '{' +
    values
      .map((v) => {
        if (v === null || v === undefined) return 'NULL';
        const s = String(v);
        return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
      })
      .join(',') +
    '}'
  );
}

export function serializeParam(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return pgArrayLiteral(v);
  return JSON.stringify(v);
}

// --- Conversão de tipos (formato texto) ----------------------------------
function toIso(ts: string): string {
  // "2026-12-01 10:00:00.123+00" -> ISO 8601
  let s = ts.replace(' ', 'T');
  if (/[+-]\d\d$/.test(s)) s += ':00';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString();
}
function parseSimpleArray(s: string): string[] {
  const inner = s.slice(1, -1);
  if (!inner) return [];
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quoted) {
      if (c === '\\') cur += inner[++i];
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}
export function parseValue(oid: number, text: string): unknown {
  switch (oid) {
    case 16:
      return text === 't';
    case 20:
    case 21:
    case 23:
    case 26:
    case 700:
    case 701:
    case 1700:
      return Number(text);
    case 114:
    case 3802:
      return JSON.parse(text);
    case 1114:
    case 1184:
      return toIso(text);
    case 1005:
    case 1007:
    case 1016:
      return parseSimpleArray(text).map(Number);
    case 1009:
    case 1015:
      return parseSimpleArray(text);
    default:
      return text;
  }
}

// --- Conexão --------------------------------------------------------------
export class Connection {
  private socket!: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  private queue: Message[] = [];
  private waiters: { resolve: (m: Message) => void; reject: (e: Error) => void }[] = [];
  private closedError: Error | null = null;
  dead = false;
  private config: PgConfig;

  constructor(config: PgConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    const cfg = this.config;
    let socket: net.Socket = await new Promise((resolve, reject) => {
      const s = net.connect({ host: cfg.host, port: cfg.port });
      s.once('connect', () => resolve(s));
      s.once('error', reject);
    });
    socket.setNoDelay(true);

    if (cfg.sslmode !== 'disable') {
      socket.write(Buffer.concat([int32(8), int32(80877103)]));
      const answer: string = await new Promise((resolve, reject) => {
        socket.once('data', (d: Buffer) => resolve(String.fromCharCode(d[0])));
        socket.once('error', reject);
      });
      if (answer === 'S') {
        const verify = cfg.sslmode === 'verify-full' || cfg.sslmode === 'verify-ca';
        socket = await new Promise((resolve, reject) => {
          // Só inclui opções definidas: o Node rejeita, por exemplo, checkServerIdentity: undefined.
          const options: tls.ConnectionOptions = { socket, rejectUnauthorized: verify };
          if (!net.isIP(cfg.host)) options.servername = cfg.host;
          if (cfg.sslRootCert) options.ca = fs.readFileSync(cfg.sslRootCert);
          if (cfg.sslmode === 'verify-ca') options.checkServerIdentity = () => undefined;
          const t = tls.connect(options);
          t.once('secureConnect', () => resolve(t));
          t.once('error', reject);
        });
      } else if (cfg.sslmode !== 'prefer') {
        socket.destroy();
        throw new Error('O servidor PostgreSQL não aceita TLS, mas sslmode exige.');
      }
    }

    this.socket = socket;
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(new Error('Conexão com o PostgreSQL encerrada')));

    const params = Buffer.concat([
      cstr('user'), cstr(cfg.user),
      cstr('database'), cstr(cfg.database),
      cstr('client_encoding'), cstr('UTF8'),
      cstr('application_name'), cstr('organizacao-tarefas'),
      Buffer.from([0]),
    ]);
    const startup = Buffer.concat([int32(params.length + 8), int32(196608), params]);
    socket.write(startup);
    await this.authenticate();
  }

  private onData(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 5) {
      const len = this.buf.readInt32BE(1);
      if (this.buf.length < len + 1) break;
      const m: Message = { type: String.fromCharCode(this.buf[0]), body: this.buf.subarray(5, len + 1) };
      this.buf = this.buf.subarray(len + 1);
      if (m.type === 'N' || m.type === 'A' || m.type === 'S') continue; // avisos, notificações, parâmetros
      const w = this.waiters.shift();
      if (w) w.resolve(m);
      else this.queue.push(m);
    }
  }

  private fail(e: Error) {
    if (this.dead) return;
    this.dead = true;
    this.closedError = e;
    for (const w of this.waiters.splice(0)) w.reject(e);
  }

  private next(): Promise<Message> {
    const m = this.queue.shift();
    if (m) return Promise.resolve(m);
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private send(b: Buffer) {
    if (this.dead) throw this.closedError ?? new Error('Conexão encerrada');
    this.socket.write(b);
  }

  private static errorFields(body: Buffer): Record<string, string> {
    const fields: Record<string, string> = {};
    let i = 0;
    while (i < body.length && body[i] !== 0) {
      const code = String.fromCharCode(body[i]);
      const end = body.indexOf(0, i + 1);
      fields[code] = body.toString('utf8', i + 1, end);
      i = end + 1;
    }
    return fields;
  }

  private async authenticate() {
    const cfg = this.config;
    let scram: { nonce: string; bare: string; serverSig?: Buffer } | null = null;
    for (;;) {
      const m = await this.next();
      if (m.type === 'E') throw new PgError(Connection.errorFields(m.body));
      if (m.type === 'K') continue;
      if (m.type === 'Z') return;
      if (m.type !== 'R') continue;
      const code = m.body.readInt32BE(0);
      if (code === 0) continue;
      if (code === 3) {
        this.send(msg('p', cstr(cfg.password)));
      } else if (code === 5) {
        const salt = m.body.subarray(4, 8);
        const inner = crypto.createHash('md5').update(cfg.password + cfg.user).digest('hex');
        const outer = crypto.createHash('md5').update(Buffer.concat([Buffer.from(inner), salt])).digest('hex');
        this.send(msg('p', cstr('md5' + outer)));
      } else if (code === 10) {
        const mechs = m.body.subarray(4).toString('utf8').split('\0').filter(Boolean);
        if (!mechs.includes('SCRAM-SHA-256')) throw new Error('Mecanismo SASL não suportado: ' + mechs.join(','));
        const nonce = crypto.randomBytes(18).toString('base64');
        const bare = `n=*,r=${nonce}`;
        const first = Buffer.from('n,,' + bare, 'utf8');
        scram = { nonce, bare };
        this.send(msg('p', cstr('SCRAM-SHA-256'), int32(first.length), first));
      } else if (code === 11) {
        if (!scram) throw new Error('SCRAM fora de ordem');
        const serverFirst = m.body.subarray(4).toString('utf8');
        const attrs = Object.fromEntries(serverFirst.split(',').map((p) => [p[0], p.slice(2)]));
        if (!attrs.r?.startsWith(scram.nonce)) throw new Error('Nonce SCRAM inválido');
        const salted = crypto.pbkdf2Sync(cfg.password.normalize('NFKC'), Buffer.from(attrs.s, 'base64'), Number(attrs.i), 32, 'sha256');
        const hmac = (key: Buffer, data: string) => crypto.createHmac('sha256', key).update(data).digest();
        const clientKey = hmac(salted, 'Client Key');
        const storedKey = crypto.createHash('sha256').update(clientKey).digest();
        const withoutProof = `c=biws,r=${attrs.r}`;
        const authMessage = `${scram.bare},${serverFirst},${withoutProof}`;
        const sig = hmac(storedKey, authMessage);
        const proof = Buffer.alloc(clientKey.length);
        for (let i = 0; i < proof.length; i++) proof[i] = clientKey[i] ^ sig[i];
        scram.serverSig = hmac(hmac(salted, 'Server Key'), authMessage);
        this.send(msg('p', Buffer.from(`${withoutProof},p=${proof.toString('base64')}`, 'utf8')));
      } else if (code === 12) {
        const final = m.body.subarray(4).toString('utf8');
        const v = final.split(',').find((p) => p.startsWith('v='))?.slice(2);
        if (!scram?.serverSig || !v || !crypto.timingSafeEqual(Buffer.from(v, 'base64'), scram.serverSig)) {
          throw new Error('Assinatura SCRAM do servidor inválida');
        }
      } else {
        throw new Error(`Método de autenticação PostgreSQL não suportado (${code})`);
      }
    }
  }

  async query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const values = params.map(serializeParam);
    const bindParts: Buffer[] = [cstr(''), cstr(''), int16(0), int16(values.length)];
    for (const v of values) {
      if (v === null) bindParts.push(int32(-1));
      else {
        const b = Buffer.from(v, 'utf8');
        bindParts.push(int32(b.length), b);
      }
    }
    bindParts.push(int16(0));
    this.send(
      Buffer.concat([
        msg('P', cstr(''), cstr(text), int16(0)),
        msg('B', ...bindParts),
        msg('D', Buffer.from('P', 'ascii'), cstr('')),
        msg('E', cstr(''), int32(0)),
        msg('S'),
      ]),
    );
    return this.collect<T>();
  }

  async simpleQuery(text: string): Promise<void> {
    this.send(msg('Q', cstr(text)));
    await this.collect();
  }

  private async collect<T>(): Promise<QueryResult<T>> {
    let fields: { name: string; oid: number }[] = [];
    const rows: T[] = [];
    let rowCount = 0;
    let error: PgError | null = null;
    for (;;) {
      const m = await this.next();
      switch (m.type) {
        case 'T': {
          const n = m.body.readInt16BE(0);
          fields = [];
          let i = 2;
          for (let f = 0; f < n; f++) {
            const end = m.body.indexOf(0, i);
            const name = m.body.toString('utf8', i, end);
            i = end + 1;
            const oid = m.body.readInt32BE(i + 6);
            i += 18;
            fields.push({ name, oid });
          }
          break;
        }
        case 'D': {
          const n = m.body.readInt16BE(0);
          let i = 2;
          const row: Record<string, unknown> = {};
          for (let f = 0; f < n; f++) {
            const len = m.body.readInt32BE(i);
            i += 4;
            if (len === -1) row[fields[f].name] = null;
            else {
              row[fields[f].name] = parseValue(fields[f].oid, m.body.toString('utf8', i, i + len));
              i += len;
            }
          }
          rows.push(row as T);
          break;
        }
        case 'C': {
          const tag = m.body.toString('utf8', 0, m.body.length - 1);
          const last = Number(tag.split(' ').pop());
          if (!Number.isNaN(last)) rowCount = last;
          break;
        }
        case 'E':
          error = new PgError(Connection.errorFields(m.body));
          break;
        case 'Z':
          if (error) throw error;
          return { rows, rowCount };
        default:
          break; // '1','2','n','I','s'
      }
    }
  }

  end() {
    if (this.dead) return;
    try {
      this.socket.write(msg('X'));
    } catch {
      /* ignora */
    }
    this.dead = true;
    this.socket.end();
  }
}

export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export class Pool implements Queryable {
  private idle: Connection[] = [];
  private total = 0;
  private waiting: ((c: Connection) => void)[] = [];
  private config: PgConfig;
  private ended = false;

  constructor(config: PgConfig) {
    this.config = config;
  }

  private async acquire(): Promise<Connection> {
    if (this.ended) throw new Error('Pool encerrado');
    for (;;) {
      const c = this.idle.pop();
      if (!c) break;
      if (!c.dead) return c;
      this.total--;
    }
    if (this.total < this.config.max) {
      this.total++;
      const c = new Connection(this.config);
      try {
        await c.connect();
      } catch (e) {
        this.total--;
        throw e;
      }
      return c;
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(c: Connection) {
    if (c.dead) {
      this.total--;
      const w = this.waiting.shift();
      if (w) this.acquire().then(w, () => undefined);
      return;
    }
    const w = this.waiting.shift();
    if (w) w(c);
    else this.idle.push(c);
  }

  async query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const c = await this.acquire();
    try {
      return await c.query<T>(text, params);
    } finally {
      this.release(c);
    }
  }

  async simpleQuery(text: string): Promise<void> {
    const c = await this.acquire();
    try {
      await c.simpleQuery(text);
    } finally {
      this.release(c);
    }
  }

  async tx<R>(fn: (q: Queryable) => Promise<R>): Promise<R> {
    const c = await this.acquire();
    try {
      await c.query('begin');
      try {
        const r = await fn(c);
        await c.query('commit');
        return r;
      } catch (e) {
        if (!c.dead) await c.query('rollback').catch(() => undefined);
        throw e;
      }
    } finally {
      this.release(c);
    }
  }

  async end() {
    this.ended = true;
    for (const c of this.idle.splice(0)) c.end();
  }
}
