// Extração de referências a issues em textos (commits, PRs) e nomes de branch.
//
// Regras da aplicação (documentadas no README):
//  - "#42" ou "GH-42" → issue 42 do MESMO repositório do evento.
//  - "dono/repo#42" ou a URL https://github.com/dono/repo/issues/42 → issue de
//    outro repositório; só é associada se esse repositório estiver acompanhado.
//  - Palavras de fechamento do GitHub (close/closes/closed/fix/fixes/fixed/
//    resolve/resolves/resolved) marcam a referência como "closing", mas isso
//    NÃO conclui a tarefa: a conclusão só acontece quando o GitHub confirma o
//    encerramento da issue.
//  - Nome de branch: "42-login", "feat/42-login", "fix/issue-42", "gh-42-x"
//    → issue 42 do repositório da branch.

export interface IssueRef {
  owner: string;
  repo: string;
  number: number;
  closing: boolean;
}

export interface RepoContext {
  owner: string;
  repo: string;
}

const CLOSING = /^(close[sd]?|fix(e[sd])?|resolve[sd]?)$/i;

const REF_RE =
  /(?:\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+)?(?:(?<![\w/.-])(?:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}))?#(\d{1,9})\b|(?<![\w-])GH-(\d{1,9})\b|https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/(\d{1,9})\b)/gi;

export function refKey(r: { owner: string; repo: string; number: number }): string {
  return `${r.owner.toLowerCase()}/${r.repo.toLowerCase()}#${r.number}`;
}

/** Remove trechos de código (```...``` e `...`) para não capturar referências dentro deles. */
function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
}

export function parseTextRefs(text: string | null | undefined, ctx: RepoContext): IssueRef[] {
  if (!text) return [];
  const out = new Map<string, IssueRef>();
  const clean = stripCode(text);
  for (const m of clean.matchAll(REF_RE)) {
    const keyword = m[1];
    let ref: IssueRef | null = null;
    if (m[4]) {
      ref = { owner: m[2] ?? ctx.owner, repo: m[3] ?? ctx.repo, number: Number(m[4]), closing: false };
    } else if (m[5]) {
      ref = { owner: ctx.owner, repo: ctx.repo, number: Number(m[5]), closing: false };
    } else if (m[8]) {
      ref = { owner: m[6], repo: m[7], number: Number(m[8]), closing: false };
    }
    if (!ref || ref.number <= 0) continue;
    ref.closing = !!keyword && CLOSING.test(keyword);
    const k = refKey(ref);
    const prev = out.get(k);
    out.set(k, prev ? { ...prev, closing: prev.closing || ref.closing } : ref);
  }
  return [...out.values()];
}

// Número precisa vir com prefixo (issue-42, gh-42) ou seguido de "-palavra"
// (42-login). Assim "release/2026" ou "v1.2" não viram referências.
const BRANCH_RE = /^(?:[A-Za-z0-9._-]+\/)*(?:(?:issues?-|gh-)(\d{1,9})(?:[-_].*)?|(\d{1,9})[-_][A-Za-z].*)$/i;

export function parseBranchRef(branch: string | null | undefined, ctx: RepoContext): IssueRef | null {
  if (!branch) return null;
  const name = branch.replace(/^refs\/heads\//, '');
  const m = BRANCH_RE.exec(name);
  if (!m) return null;
  const n = Number(m[1] ?? m[2]);
  if (!n) return null;
  return { owner: ctx.owner, repo: ctx.repo, number: n, closing: false };
}

export function mergeRefs(...lists: (IssueRef | null | undefined | IssueRef[])[]): IssueRef[] {
  const out = new Map<string, IssueRef>();
  for (const l of lists) {
    const arr = Array.isArray(l) ? l : l ? [l] : [];
    for (const r of arr) {
      const k = refKey(r);
      const prev = out.get(k);
      out.set(k, prev ? { ...prev, closing: prev.closing || r.closing } : r);
    }
  }
  return [...out.values()];
}
