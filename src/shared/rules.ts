// Regras de automação: dado um evento do GitHub e o estado atual da tarefa,
// decide o que muda. Funções puras, testadas em tests/unit/rules.test.ts.
import type { TaskStatus } from './types.ts';

export interface LinkedTaskState {
  status: TaskStatus;
  issueState: 'open' | 'closed' | 'deleted' | null;
  githubUpdatedAt: string | null;
}

export interface IssueSnapshot {
  state: 'open' | 'closed';
  updatedAt: string;
  title: string;
  body: string | null;
}

export interface TaskPatch {
  status?: TaskStatus;
  issueState?: 'open' | 'closed' | 'deleted';
  title?: string;
  description?: string;
  githubUpdatedAt?: string;
  completedAt?: string | null;
}

export interface Decision {
  /** false quando o evento é mais antigo que a informação já gravada. */
  apply: boolean;
  patch: TaskPatch;
  kind: string;
  message: string;
}

/** Evento é antigo se o updated_at recebido for anterior ao último aplicado. */
export function isStale(incoming: string | null | undefined, stored: string | null | undefined): boolean {
  if (!incoming || !stored) return false;
  return Date.parse(incoming) < Date.parse(stored);
}

/** Aplica o estado de uma issue (webhook ou sincronização) a uma tarefa vinculada. */
export function decideIssueState(task: LinkedTaskState, issue: IssueSnapshot, nowIso: string): Decision {
  if (isStale(issue.updatedAt, task.githubUpdatedAt)) {
    return { apply: false, patch: {}, kind: 'stale_ignored', message: 'Evento antigo ignorado (já existe informação mais recente).' };
  }
  const patch: TaskPatch = {
    title: issue.title,
    description: issue.body ?? '',
    githubUpdatedAt: issue.updatedAt,
    issueState: issue.state,
  };
  if (issue.state === 'closed' && task.status !== 'done') {
    patch.status = 'done';
    patch.completedAt = nowIso;
    return { apply: true, patch, kind: 'issue_closed', message: 'Issue encerrada no GitHub — tarefa movida para Concluído.' };
  }
  if (issue.state === 'open' && (task.status === 'done' || task.issueState === 'closed')) {
    patch.status = 'todo';
    patch.completedAt = null;
    return { apply: true, patch, kind: 'issue_reopened', message: 'Issue reaberta no GitHub — tarefa devolvida para A fazer.' };
  }
  return { apply: true, patch, kind: 'issue_updated', message: 'Dados da issue atualizados a partir do GitHub.' };
}

export interface PullRequestSnapshot {
  action: string;
  draft: boolean;
  merged: boolean;
  state: 'open' | 'closed';
  number: number;
  title: string;
}

export interface PrDecision {
  moveTo: TaskStatus | null;
  kind: string;
  message: string;
  /** Após merge, confirmar no GitHub se a issue foi encerrada. */
  verifyIssueClosed: boolean;
}

export function prState(pr: { draft: boolean; merged: boolean; state: string }): string {
  if (pr.merged) return 'merged';
  if (pr.state === 'closed') return 'closed';
  return pr.draft ? 'draft' : 'open';
}

/** Regras para pull requests relacionados. Nenhum PR conclui uma tarefa sozinho. */
export function decidePullRequest(task: { status: TaskStatus }, pr: PullRequestSnapshot): PrDecision {
  const label = `PR #${pr.number}`;
  // Só transições que tornam o PR "pronto para revisão" movem a tarefa.
  // 'sync_new' = sincronização manual encontrou um PR aberto ainda desconhecido.
  // edited/synchronize apenas atualizam o vínculo, respeitando a coluna escolhida pelo usuário.
  const readyAction = ['opened', 'reopened', 'ready_for_review', 'sync_new'].includes(pr.action);
  if (pr.state === 'open' && !pr.draft && readyAction) {
    const canMove = task.status === 'todo' || task.status === 'in_progress';
    return {
      moveTo: canMove ? 'in_review' : null,
      kind: 'pr_ready',
      message: canMove ? `${label} pronto para revisão — tarefa movida para Em revisão.` : `${label} aberto e pronto para revisão.`,
      verifyIssueClosed: false,
    };
  }
  if (pr.state === 'open' && pr.draft) {
    return { moveTo: null, kind: 'pr_draft', message: `${label} aberto como rascunho.`, verifyIssueClosed: false };
  }
  if (pr.state === 'closed' && pr.merged) {
    return {
      moveTo: null,
      kind: 'pr_merged',
      message: `${label} recebeu merge. A tarefa só é concluída quando a issue for encerrada.`,
      verifyIssueClosed: true,
    };
  }
  if (pr.state === 'closed') {
    return { moveTo: null, kind: 'pr_closed', message: `${label} fechado sem merge.`, verifyIssueClosed: false };
  }
  return { moveTo: null, kind: 'pr_updated', message: `${label} atualizado.`, verifyIssueClosed: false };
}
