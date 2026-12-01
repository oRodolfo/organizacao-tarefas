import { useState } from 'react';
import {
  LuCalendarClock, LuCheck, LuCircleDot, LuClock, LuEllipsis, LuExternalLink, LuFlag, LuGitBranch, LuGripVertical,
  LuPlay, LuRotateCcw, LuArrowRight,
} from 'react-icons/lu';
import type { Priority, Task, TaskStatus } from '../../shared/types.ts';
import { PRIORITY_LABEL, STATUS_LABEL, STATUSES } from '../../shared/types.ts';
import { addDays, formatMinutes, formatShort, relativeLabel, startOfWeek, dayOfWeek } from '../../shared/dates.ts';
import { api, invalidate } from '../lib/api.ts';
import { setTaskParam } from '../lib/router.tsx';
import { useToast } from '../lib/toast.tsx';
import { cn, timeAgo } from '../lib/utils.ts';
import { Badge, Button, Menu } from './ui.tsx';

export function PriorityBadge({ priority }: { priority: Priority }) {
  const variant = priority === 'urgent' ? 'destructive' : priority === 'high' ? 'warning' : priority === 'medium' ? 'primary' : 'outline';
  return (
    <Badge variant={variant} title={`Prioridade ${PRIORITY_LABEL[priority].toLowerCase()}`}>
      <LuFlag aria-hidden />
      {PRIORITY_LABEL[priority]}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: TaskStatus }) {
  const variant = status === 'done' ? 'success' : status === 'in_review' ? 'warning' : status === 'in_progress' ? 'primary' : 'outline';
  return <Badge variant={variant}>{STATUS_LABEL[status]}</Badge>;
}

/** Ações de status com feedback e sem "conclusão falsa": só atualiza a tela após a confirmação do servidor. */
export function useTaskActions() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast('success', ok);
      invalidate();
    } catch (e) {
      toast('error', (e as Error).message);
      invalidate();
    } finally {
      setBusy(null);
    }
  };
  return {
    busy,
    setStatus: (task: Task, status: TaskStatus, position?: number) =>
      run(
        `${task.id}:status`,
        async () => {
          const r = await api<{ github: string | null; demoNote?: string }>(`/api/tasks/${task.id}/status`, { method: 'POST', body: { status, position } });
          if (r.demoNote) toast('info', r.demoNote);
        },
        status === 'done'
          ? task.issue && !task.repository?.isDemo
            ? `Issue #${task.issue.number} encerrada no GitHub. Tarefa concluída.`
            : 'Tarefa concluída.'
          : `Movida para ${STATUS_LABEL[status]}.`,
      ),
    reschedule: (task: Task, date: string | null) =>
      run(
        `${task.id}:date`,
        () => api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { plannedDate: date } }),
        date ? `Planejada para ${formatShort(date)}.` : 'Removida do planejamento.',
      ),
  };
}

export function RescheduleMenu({ task, today, onPick }: { task: Task; today: string; onPick: (date: string | null) => void }) {
  const nextMonday = (() => {
    const s = startOfWeek(today);
    return addDays(s, 7);
  })();
  const [custom, setCustom] = useState(task.plannedDate ?? today);
  const dow = dayOfWeek(today);
  return (
    <Menu
      label={`Reagendar "${task.title}"`}
      testId="reschedule-menu"
      trigger={<LuCalendarClock />}
      items={[
        { label: 'Hoje', onSelect: () => onPick(today), disabled: task.plannedDate === today },
        { label: 'Amanhã', onSelect: () => onPick(addDays(today, 1)) },
        ...(dow >= 1 && dow <= 4 ? [{ label: 'Sexta-feira', onSelect: () => onPick(addDays(today, 5 - dow)) }] : []),
        { label: 'Próxima segunda', onSelect: () => onPick(nextMonday) },
        'separator' as const,
        {
          custom: (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (custom) onPick(custom);
              }}
            >
              <label className="sr-only" htmlFor={`date-${task.id}`}>Escolher data</label>
              <input
                id={`date-${task.id}`}
                type="date"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                className="h-8 flex-1 rounded-md border border-input bg-card px-2 text-sm"
              />
              <Button size="sm" type="submit" variant="secondary">OK</Button>
            </form>
          ),
        },
        'separator' as const,
        { label: 'Remover do planejamento', onSelect: () => onPick(null), disabled: !task.plannedDate },
      ]}
    />
  );
}

export function MoveMenu({ task, onMove }: { task: Task; onMove: (s: TaskStatus) => void }) {
  return (
    <Menu
      label={`Mover "${task.title}" para outra coluna`}
      testId="move-menu"
      trigger={<LuArrowRight />}
      items={STATUSES.map((s) => ({ label: STATUS_LABEL[s], onSelect: () => onMove(s), disabled: s === task.status }))}
    />
  );
}

function ActivityLine({ task }: { task: Task }) {
  if (!task.lastActivity) return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={task.lastActivity.message}>
      <LuGitBranch className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{task.lastActivity.message}</span>
      <span className="shrink-0">· {timeAgo(task.lastActivity.occurredAt)}</span>
    </p>
  );
}

export function TaskMeta({ task, today, showPlanned = true }: { task: Task; today: string; showPlanned?: boolean }) {
  const overdueDue = task.dueDate && task.dueDate < today && task.status !== 'done';
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <PriorityBadge priority={task.priority} />
      {task.estimateMinutes ? (
        <Badge variant="outline" title="Estimativa">
          <LuClock aria-hidden />
          {formatMinutes(task.estimateMinutes)}
        </Badge>
      ) : null}
      {showPlanned && task.plannedDate && (
        <Badge variant={task.plannedDate < today && task.status !== 'done' ? 'warning' : 'outline'} title="Data planejada">
          <LuCalendarClock aria-hidden />
          {relativeLabel(task.plannedDate, today)}
        </Badge>
      )}
      {task.dueDate && (
        <Badge variant={overdueDue ? 'destructive' : 'outline'} title="Prazo final">
          prazo {relativeLabel(task.dueDate, today)}
        </Badge>
      )}
      {task.repository && (
        <Badge variant="outline" title={task.repository.isDemo ? 'Repositório de exemplo (modo demonstração)' : 'Repositório'}>
          <LuCircleDot aria-hidden />
          {task.repository.fullName}
          {task.issue ? `#${task.issue.number}` : ''}
          {task.repository.isDemo ? ' · exemplo' : ''}
        </Badge>
      )}
    </div>
  );
}

export function TaskCard({
  task, today, variant = 'list', draggable, onDragStart, showPlanned = true, actions,
}: {
  task: Task;
  today: string;
  variant?: 'list' | 'board' | 'compact';
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  showPlanned?: boolean;
  actions: ReturnType<typeof useTaskActions>;
}) {
  const done = task.status === 'done';
  const busy = actions.busy?.startsWith(task.id);
  const icons = (
        <div className="flex shrink-0 items-center gap-0.5">
          {task.issue?.url && (
            <a
              href={task.issue.url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              aria-label={`Abrir issue #${task.issue.number} no GitHub`}
              title="Abrir issue no GitHub"
            >
              <LuExternalLink className="size-4" />
            </a>
          )}
          <RescheduleMenu task={task} today={today} onPick={(d) => actions.reschedule(task, d)} />
          {variant === 'board' && <MoveMenu task={task} onMove={(s) => actions.setStatus(task, s)} />}
          <Menu
            label={`Mais ações para "${task.title}"`}
            trigger={<LuEllipsis />}
            items={[
              { label: 'Abrir detalhes', onSelect: () => setTaskParam(task.id) },
              ...(variant !== 'board'
                ? STATUSES.filter((s) => s !== task.status).map((s) => ({ label: `Mover para ${STATUS_LABEL[s]}`, onSelect: () => actions.setStatus(task, s) }))
                : []),
            ]}
          />
        </div>
  );
  return (
    <article
      data-testid="task-card"
      data-task-id={task.id}
      data-status={task.status}
      aria-label={task.title}
      draggable={draggable}
      onDragStart={onDragStart}
      className={cn(
        'group relative flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs transition-shadow hover:shadow-sm',
        done && 'opacity-70',
        busy && 'animate-pulse',
        draggable && 'cursor-grab select-none active:cursor-grabbing',
      )}
    >
      <div className="flex items-start gap-2">
        {draggable && <LuGripVertical className="mt-0.5 size-4 shrink-0 text-muted-foreground/60 max-md:hidden" aria-hidden />}
        {/* <span role=button> (e não <button>/<a>): o Chrome não inicia o arrastar a partir de botões ou links,
            e o título é a área mais usada para pegar o cartão. Teclado: Enter/Espaço abrem os detalhes. */}
        <span
          role="button"
          tabIndex={0}
          className={cn('min-w-0 flex-1 cursor-pointer text-left text-sm font-medium leading-snug hover:underline', done && 'line-through')}
          onClick={() => setTaskParam(task.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setTaskParam(task.id);
            }
          }}
        >
          {task.title}
        </span>
        {variant === 'list' && icons}
      </div>
      {variant !== 'compact' && <TaskMeta task={task} today={today} showPlanned={showPlanned} />}
      {variant !== 'compact' && <ActivityLine task={task} />}
      {variant !== 'list' && (
        <div className="-mb-1 flex items-center justify-between gap-1">
          <span className="text-xs text-muted-foreground">
            {variant === 'compact' ? [task.estimateMinutes ? formatMinutes(task.estimateMinutes) : null, task.repository ? `${task.repository.fullName.split('/')[1]}${task.issue ? `#${task.issue.number}` : ''}` : null].filter(Boolean).join(' · ') : ''}
          </span>
          {icons}
        </div>
      )}
      {variant === 'list' && (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={task.status} />
          <div className="ml-auto flex gap-2">
            {task.status === 'todo' && (
              <Button size="sm" variant="outline" onClick={() => actions.setStatus(task, 'in_progress')} disabled={busy}>
                <LuPlay aria-hidden /> Começar
              </Button>
            )}
            {!done && (
              <Button size="sm" onClick={() => actions.setStatus(task, 'done')} loading={actions.busy === `${task.id}:status`}>
                <LuCheck aria-hidden /> Concluir
              </Button>
            )}
            {done && (
              <Button size="sm" variant="ghost" onClick={() => actions.setStatus(task, 'todo')} loading={actions.busy === `${task.id}:status`}>
                <LuRotateCcw aria-hidden /> Reabrir
              </Button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
