import { useEffect, useId, useState, type FormEvent } from 'react';
import { LuExternalLink, LuGitBranch, LuGitCommitHorizontal, LuGitPullRequest, LuHistory, LuTrash2 } from 'react-icons/lu';
import type { Priority, TaskDetail, TaskStatus } from '../../shared/types.ts';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../../shared/types.ts';
import { api, invalidate, useQuery } from '../lib/api.ts';
import { setTaskParam } from '../lib/router.tsx';
import { useToast } from '../lib/toast.tsx';
import { formatDateTime } from '../lib/utils.ts';
import { Badge, Button, Dialog, ErrorState, Field, Input, LoadingList, Select, Textarea } from './ui.tsx';
import { useTaskActions } from './task-bits.tsx';
import { convertEstimate, estimateMinutes, type EstimateUnit } from '../lib/estimates.ts';

interface FormValues {
  title: string;
  description: string;
  priority: Priority;
  plannedDate: string;
  dueDate: string;
  estimate: string;
  estimateUnit: EstimateUnit;
}

function toBody(v: FormValues, includeContent: boolean) {
  const est = estimateMinutes(v.estimate, v.estimateUnit);
  return {
    ...(includeContent ? { title: v.title.trim(), description: v.description } : {}),
    priority: v.priority,
    plannedDate: v.plannedDate || null,
    dueDate: v.dueDate || null,
    estimateMinutes: est,
  };
}

function TaskFields({ v, set, contentLocked }: { v: FormValues; set: (p: Partial<FormValues>) => void; contentLocked: boolean }) {
  const id = useId();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Título" htmlFor={`${id}-title`} className="sm:col-span-2" hint={contentLocked ? 'Gerenciado pelo GitHub (edite na issue).' : undefined}>
        <Input id={`${id}-title`} value={v.title} onChange={(e) => set({ title: e.target.value })} required maxLength={300} readOnly={contentLocked} autoFocus={!contentLocked} />
      </Field>
      <Field label="Descrição" htmlFor={`${id}-desc`} className="sm:col-span-2">
        <Textarea id={`${id}-desc`} value={v.description} onChange={(e) => set({ description: e.target.value })} readOnly={contentLocked} rows={4} />
      </Field>
      <Field label="Prioridade" htmlFor={`${id}-prio`}>
        <Select id={`${id}-prio`} value={v.priority} onChange={(e) => set({ priority: e.target.value as Priority })}>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>
          ))}
        </Select>
      </Field>
      <Field label="Tempo estimado" htmlFor={`${id}-est`} hint="Ex.: 1,5 hora equivale a 1h30. Valores arredondados ao minuto mais próximo.">
        <div className="flex gap-2">
          <Input id={`${id}-est`} type="number" min={0} max={v.estimateUnit === 'hours' ? 168 : 10080} step={v.estimateUnit === 'hours' ? 'any' : 1} inputMode="decimal" value={v.estimate} onChange={(e) => set({ estimate: e.target.value })} placeholder={v.estimateUnit === 'hours' ? 'ex.: 1,5' : 'ex.: 90'} className="min-w-0 flex-1" />
          <label htmlFor={`${id}-est-unit`} className="sr-only">Unidade da estimativa</label>
          <Select id={`${id}-est-unit`} value={v.estimateUnit} onChange={(e) => {
            const unit = e.target.value as EstimateUnit;
            set({ estimate: convertEstimate(v.estimate, v.estimateUnit, unit), estimateUnit: unit });
          }} className="w-28">
            <option value="hours">Horas</option>
            <option value="minutes">Minutos</option>
          </Select>
        </div>
      </Field>
      <Field label="Data planejada (quando fazer)" htmlFor={`${id}-plan`}>
        <Input id={`${id}-plan`} type="date" value={v.plannedDate} onChange={(e) => set({ plannedDate: e.target.value })} />
      </Field>
      <Field label="Prazo final (opcional)" htmlFor={`${id}-due`}>
        <Input id={`${id}-due`} type="date" value={v.dueDate} onChange={(e) => set({ dueDate: e.target.value })} />
      </Field>
    </div>
  );
}

export function CreateTaskDialog({ open, onClose, defaultDate }: { open: boolean; onClose: () => void; defaultDate?: string | null }) {
  const toast = useToast();
  const empty: FormValues = { title: '', description: '', priority: 'medium', plannedDate: defaultDate ?? '', dueDate: '', estimate: '', estimateUnit: 'hours' };
  const [v, setV] = useState(empty);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setV({ ...empty, plannedDate: defaultDate ?? '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultDate]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!v.title.trim()) return;
    setSaving(true);
    try {
      await api('/api/tasks', { method: 'POST', body: toBody(v, true) });
      toast('success', 'Tarefa criada.');
      invalidate();
      onClose();
    } catch (err) {
      toast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Nova tarefa" description="Tarefa pessoal. Tarefas de desenvolvimento podem vir das issues do GitHub.">
      <form onSubmit={submit} className="flex flex-col gap-5">
        <TaskFields v={v} set={(p) => setV((x) => ({ ...x, ...p }))} contentLocked={false} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" loading={saving}>Criar tarefa</Button>
        </div>
      </form>
    </Dialog>
  );
}

const SOURCE_LABEL: Record<string, string> = { manual: 'Manual', github: 'GitHub', system: 'Sistema', demo: 'Exemplo' };

export function TaskDetailDialog({ taskId }: { taskId: string | null }) {
  const { data, error, loading, reload } = useQuery<{ task: TaskDetail }>(taskId ? `/api/tasks/${taskId}` : null);
  const toast = useToast();
  const actions = useTaskActions();
  const task = data?.task && data.task.id === taskId ? data.task : null;
  const [v, setV] = useState<FormValues | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (task)
      setV({
        title: task.title,
        description: task.description,
        priority: task.priority,
        plannedDate: task.plannedDate ?? '',
        dueDate: task.dueDate ?? '',
        estimate: convertEstimate(task.estimateMinutes?.toString() ?? '', 'minutes', 'hours'),
        estimateUnit: 'hours',
      });
  }, [task?.id, task?.updatedAt]);
  const close = () => setTaskParam(null);
  const linked = !!task?.issue && !task.repository?.isDemo && task.issue.state !== 'deleted';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!task || !v) return;
    setSaving(true);
    try {
      await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: toBody(v, !linked) });
      toast('success', 'Alterações salvas.');
      invalidate();
    } catch (err) {
      toast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!task || !confirmDelete) return setConfirmDelete(true);
    try {
      await api(`/api/tasks/${task.id}`, { method: 'DELETE' });
      toast('success', 'Tarefa excluída.');
      close();
      invalidate();
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setConfirmDelete(false), [taskId]);

  return (
    <Dialog open={!!taskId} onClose={close} title={task ? 'Detalhes da tarefa' : 'Carregando tarefa'} className="max-w-3xl">
      {error && !task && <ErrorState message={error.message} onRetry={reload} />}
      {loading && !task && !error && <LoadingList rows={4} />}
      {task && v && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="detail-status" className="text-sm font-medium">Status</label>
            <Select
              id="detail-status"
              className="w-auto"
              value={task.status}
              disabled={actions.busy !== null}
              onChange={(e) => actions.setStatus(task, e.target.value as TaskStatus)}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]}</option>
              ))}
            </Select>
            {linked && (
              <p className="text-xs text-muted-foreground">
                Concluir encerra a issue no GitHub; reabrir a reabre. Entre colunas abertas é só organização local.
              </p>
            )}
          </div>

          <form onSubmit={save} className="flex flex-col gap-4">
            <TaskFields v={v} set={(p) => setV((x) => (x ? { ...x, ...p } : x))} contentLocked={linked} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!linked ? (
                <Button variant={confirmDelete ? 'destructive' : 'ghost'} onClick={remove}>
                  <LuTrash2 aria-hidden /> {confirmDelete ? 'Confirmar exclusão' : 'Excluir'}
                </Button>
              ) : (
                <span />
              )}
              <Button type="submit" loading={saving}>Salvar alterações</Button>
            </div>
          </form>

          <section aria-labelledby="gh-section" className="flex flex-col gap-3 rounded-lg border p-4">
            <h3 id="gh-section" className="text-sm font-semibold">GitHub</h3>
            {task.repository ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="outline">{task.repository.fullName}{task.repository.isDemo ? ' · exemplo' : ''}</Badge>
                {task.issue && (
                  <>
                    <span>Issue #{task.issue.number}</span>
                    <Badge variant={task.issue.state === 'closed' ? 'success' : task.issue.state === 'deleted' ? 'destructive' : 'primary'}>
                      {task.issue.state === 'closed' ? 'fechada' : task.issue.state === 'deleted' ? 'removida' : 'aberta'}
                    </Badge>
                    {task.issue.url && (
                      <a className="inline-flex items-center gap-1 text-primary hover:underline" href={task.issue.url} target="_blank" rel="noreferrer noopener">
                        Abrir no GitHub <LuExternalLink className="size-3.5" aria-hidden />
                      </a>
                    )}
                  </>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Tarefa pessoal, sem vínculo com o GitHub.</p>
            )}
            {task.refs.length > 0 ? (
              <ul className="flex flex-col gap-1.5 text-sm" aria-label="Branches, commits e pull requests relacionados">
                {task.refs.map((r) => (
                  <li key={`${r.kind}:${r.key}`} className="flex min-w-0 items-center gap-2">
                    {r.kind === 'branch' ? <LuGitBranch className="size-4 shrink-0" aria-label="Branch" /> : r.kind === 'commit' ? <LuGitCommitHorizontal className="size-4 shrink-0" aria-label="Commit" /> : <LuGitPullRequest className="size-4 shrink-0" aria-label="Pull request" />}
                    {r.url ? (
                      <a className="truncate hover:underline" href={r.url} target="_blank" rel="noreferrer noopener">
                        {r.kind === 'commit' ? `${r.key.slice(0, 7)} · ${r.title ?? ''}` : r.kind === 'pull_request' ? `${r.key} · ${r.title ?? ''}` : r.title ?? r.key}
                      </a>
                    ) : (
                      <span className="truncate">{r.title ?? r.key}</span>
                    )}
                    {r.state && <Badge variant={r.state === 'merged' ? 'success' : r.state === 'closed' ? 'destructive' : 'outline'}>{r.state}</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              task.repository && <p className="text-sm text-muted-foreground">Nenhuma branch, commit ou PR relacionado ainda.</p>
            )}
          </section>

          <section aria-labelledby="hist-section" className="flex flex-col gap-3">
            <h3 id="hist-section" className="flex items-center gap-2 text-sm font-semibold"><LuHistory aria-hidden /> Histórico</h3>
            <ol className="flex flex-col gap-2 border-l pl-4">
              {task.events.map((e) => (
                <li key={e.id} className="text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={e.source === 'github' ? 'primary' : e.source === 'system' ? 'destructive' : 'outline'}>{SOURCE_LABEL[e.source]}</Badge>
                    <time className="text-xs text-muted-foreground" dateTime={e.occurredAt}>{formatDateTime(e.occurredAt)}</time>
                  </div>
                  <p className="mt-0.5">{e.message}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </Dialog>
  );
}
