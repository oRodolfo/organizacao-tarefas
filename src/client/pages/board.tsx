import { useMemo, useState, type DragEvent } from 'react';
import { LuPlus } from 'react-icons/lu';
import type { Task, TaskStatus } from '../../shared/types.ts';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../../shared/types.ts';
import { addDays, startOfWeek } from '../../shared/dates.ts';
import { useQuery } from '../lib/api.ts';
import { cn } from '../lib/utils.ts';
import { Button, ErrorState, LoadingList, Select } from '../components/ui.tsx';
import { TaskCard, useTaskActions } from '../components/task-bits.tsx';
import { CreateTaskDialog } from '../components/task-dialogs.tsx';

type DateFilter = 'all' | 'today' | 'week' | 'overdue' | 'none';

export function BoardPage() {
  const { data, error, loading, reload } = useQuery<{ tasks: Task[]; today: string }>('/api/tasks');
  const actions = useTaskActions();
  const [repo, setRepo] = useState('all');
  const [priority, setPriority] = useState('all');
  const [date, setDate] = useState<DateFilter>('all');
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: TaskStatus; beforeId: string | null } | null>(null);
  const [creating, setCreating] = useState(false);

  const repos = useMemo(() => {
    const m = new Map<number, string>();
    for (const t of data?.tasks ?? []) if (t.repository) m.set(t.repository.id, t.repository.fullName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);

  if (error && !data) return <ErrorState message={error.message} onRetry={reload} />;
  const today = data?.today ?? '';
  const weekStart = today ? startOfWeek(today) : '';
  const filtered = (data?.tasks ?? []).filter((t) => {
    if (repo === 'none' && t.repository) return false;
    if (repo !== 'all' && repo !== 'none' && String(t.repository?.id) !== repo) return false;
    if (priority !== 'all' && t.priority !== priority) return false;
    if (date === 'today' && t.plannedDate !== today) return false;
    if (date === 'week' && (!t.plannedDate || t.plannedDate < weekStart || t.plannedDate > addDays(weekStart, 6))) return false;
    if (date === 'overdue' && (!t.plannedDate || t.plannedDate >= today || t.status === 'done')) return false;
    if (date === 'none' && t.plannedDate) return false;
    return true;
  });
  const columns = STATUSES.map((s) => ({
    status: s,
    tasks: filtered.filter((t) => t.status === s).sort((a, b) => a.position - b.position),
  }));

  const onDrop = (e: DragEvent, status: TaskStatus) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain') || dragId;
    const task = data?.tasks.find((t) => t.id === id);
    setDragId(null);
    const beforeId = over?.beforeId ?? null;
    setOver(null);
    if (!task) return;
    const col = columns.find((c) => c.status === status)!.tasks.filter((t) => t.id !== task.id);
    let position: number;
    const idx = beforeId ? col.findIndex((t) => t.id === beforeId) : -1;
    if (idx === -1) position = (col.at(-1)?.position ?? 0) + 1024;
    else if (idx === 0) position = col[0].position - 1024;
    else position = (col[idx - 1].position + col[idx].position) / 2;
    if (task.status === status && position === task.position) return;
    actions.setStatus(task, status, position);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">Quadro</h1>
        <Button onClick={() => setCreating(true)}>
          <LuPlus aria-hidden /> Nova tarefa
        </Button>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtros do quadro">
        <label className="sr-only" htmlFor="f-repo">Filtrar por repositório</label>
        <Select id="f-repo" value={repo} onChange={(e) => setRepo(e.target.value)} className="w-auto">
          <option value="all">Todos os repositórios</option>
          <option value="none">Sem repositório (pessoais)</option>
          {repos.map(([id, name]) => (
            <option key={id} value={String(id)}>{name}</option>
          ))}
        </Select>
        <label className="sr-only" htmlFor="f-prio">Filtrar por prioridade</label>
        <Select id="f-prio" value={priority} onChange={(e) => setPriority(e.target.value)} className="w-auto">
          <option value="all">Todas as prioridades</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>
          ))}
        </Select>
        <label className="sr-only" htmlFor="f-date">Filtrar por data planejada</label>
        <Select id="f-date" value={date} onChange={(e) => setDate(e.target.value as DateFilter)} className="w-auto">
          <option value="all">Qualquer data planejada</option>
          <option value="today">Planejadas para hoje</option>
          <option value="week">Planejadas nesta semana</option>
          <option value="overdue">Pendências (datas passadas)</option>
          <option value="none">Sem data planejada</option>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        Arraste os cartões entre colunas ou use o botão de seta em cada cartão. Mover uma tarefa vinculada para “Concluído” encerra a issue no GitHub.
      </p>
      {!data && loading ? (
        <LoadingList rows={4} label="Carregando quadro" />
      ) : (
        <div className="-mx-4 flex snap-x gap-4 overflow-x-auto px-4 pb-4 md:mx-0 md:grid md:grid-cols-4 md:overflow-visible md:px-0">
          {columns.map((col) => (
            <section
              key={col.status}
              aria-labelledby={`col-${col.status}`}
              data-testid={`column-${col.status}`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (!over || over.status !== col.status) setOver({ status: col.status, beforeId: null });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
              }}
              onDrop={(e) => onDrop(e, col.status)}
              className={cn(
                'flex w-[80vw] max-w-sm shrink-0 snap-start flex-col gap-2 rounded-xl bg-muted/60 p-3 md:w-auto md:max-w-none',
                over?.status === col.status && 'ring-2 ring-ring',
              )}
            >
              <h2 id={`col-${col.status}`} className="flex items-center justify-between px-1 text-sm font-semibold">
                {STATUS_LABEL[col.status]}
                <span className="rounded-full bg-card px-2 text-xs text-muted-foreground" aria-label={`${col.tasks.length} tarefas`}>{col.tasks.length}</span>
              </h2>
              <div className="flex min-h-24 flex-col gap-2">
                {col.tasks.map((t) => (
                  <div
                    key={t.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const before = e.clientY < rect.top + rect.height / 2;
                      const i = col.tasks.findIndex((x) => x.id === t.id);
                      const beforeId = before ? t.id : (col.tasks[i + 1]?.id ?? null);
                      if (over?.beforeId !== beforeId || over?.status !== col.status) setOver({ status: col.status, beforeId });
                    }}
                    className={cn(over?.status === col.status && over.beforeId === t.id && dragId !== t.id && 'border-t-2 border-primary pt-1')}
                  >
                    <TaskCard
                      task={t}
                      today={today}
                      variant="board"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', t.id);
                        e.dataTransfer.effectAllowed = 'move';
                        setDragId(t.id);
                      }}
                      actions={actions}
                    />
                  </div>
                ))}
                {col.tasks.length === 0 && <p className="px-1 py-6 text-center text-xs text-muted-foreground">Solte tarefas aqui</p>}
              </div>
            </section>
          ))}
        </div>
      )}
      <CreateTaskDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
