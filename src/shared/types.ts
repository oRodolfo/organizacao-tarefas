export const STATUSES = ['todo', 'in_progress', 'in_review', 'done'] as const;
export type TaskStatus = (typeof STATUSES)[number];

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'A fazer',
  in_progress: 'Em andamento',
  in_review: 'Em revisão',
  done: 'Concluído',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
  urgent: 'Urgente',
};

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export interface RepoSummary {
  id: number;
  fullName: string;
  htmlUrl: string | null;
  isDemo: boolean;
}

export interface TaskActivity {
  kind: string;
  message: string;
  source: 'manual' | 'github' | 'system' | 'demo';
  occurredAt: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  plannedDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  position: number;
  completedAt: string | null;
  repository: RepoSummary | null;
  issue: {
    number: number;
    state: 'open' | 'closed' | 'deleted' | null;
    url: string | null;
  } | null;
  lastActivity: TaskActivity | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRef {
  kind: 'branch' | 'commit' | 'pull_request';
  key: string;
  title: string | null;
  url: string | null;
  state: string | null;
  updatedAt: string;
}

export interface TaskEvent {
  id: number;
  source: 'manual' | 'github' | 'system' | 'demo';
  kind: string;
  message: string;
  occurredAt: string;
}

export interface TaskDetail extends Task {
  refs: TaskRef[];
  events: TaskEvent[];
}

/**
 * Propriedade dos campos.
 * GitHub (fonte da verdade, somente leitura na plataforma para tarefas vinculadas):
 *   título, descrição, estado aberta/fechada, número e URL da issue.
 * Plataforma (planejamento pessoal):
 *   prioridade, estimativa, data planejada, prazo, posição e coluna entre os
 *   estados abertos (A fazer / Em andamento / Em revisão).
 * "Concluído" de uma tarefa vinculada só existe quando a issue está fechada no GitHub.
 */
export const GITHUB_OWNED_FIELDS = ['title', 'description', 'issue_state', 'issue_number', 'issue_url'] as const;
export const PLATFORM_OWNED_FIELDS = ['priority', 'estimate_minutes', 'planned_date', 'due_date', 'position', 'status (abertos)'] as const;
