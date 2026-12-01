import { useState, type DragEvent } from 'react';
import { LuChevronLeft, LuChevronRight, LuPlus } from 'react-icons/lu';
import type { Task } from '../../shared/types.ts';
import { addDays, formatMinutes, formatShort, weekDays } from '../../shared/dates.ts';
import { useQuery } from '../lib/api.ts';
import { cn } from '../lib/utils.ts';
import { Button, ErrorState, LoadingList } from '../components/ui.tsx';
import { TaskCard, useTaskActions } from '../components/task-bits.tsx';
import { CreateTaskDialog } from '../components/task-dialogs.tsx';

interface WeekData {
  start: string;
  end: string;
  today: string;
  timezone: string;
  tasks: Task[];
  unplanned: Task[];
}

export function PlannerPage() {
  const [anchor, setAnchor] = useState<string | null>(null);
  const { data, error, loading, reload } = useQuery<WeekData>(`/api/week${anchor ? `?start=${anchor}` : ''}`);
  const actions = useTaskActions();
  const [over, setOver] = useState<string | null>(null);
  const [createFor, setCreateFor] = useState<string | null | undefined>(undefined);

  if (error && !data) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return loading ? <LoadingList rows={6} label="Carregando semana" /> : null;

  const days = weekDays(data.start);
  const all = [...data.tasks, ...data.unplanned];
  const drop = (e: DragEvent, date: string | null) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const task = all.find((t) => t.id === id);
    if (task && task.plannedDate !== date) actions.reschedule(task, date);
  };
  const zone = (key: string, date: string | null) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      if (over !== key) setOver(key);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(null);
    },
    onDrop: (e: DragEvent) => drop(e, date),
  });
  const dragStart = (t: Task) => (e: DragEvent) => {
    e.dataTransfer.setData('text/plain', t.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Planejamento</h1>
          <p className="text-sm text-muted-foreground" data-testid="week-range">
            {formatShort(data.start)} – {formatShort(data.end)} · fuso {data.timezone}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={() => setAnchor(addDays(data.start, -7))} aria-label="Semana anterior">
            <LuChevronLeft />
          </Button>
          <Button variant="outline" onClick={() => setAnchor(null)}>Esta semana</Button>
          <Button variant="outline" size="icon" onClick={() => setAnchor(addDays(data.start, 7))} aria-label="Próxima semana">
            <LuChevronRight />
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Arraste tarefas entre os dias ou use o botão de calendário em cada cartão para reagendar.</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-[repeat(7,minmax(0,1fr))_minmax(0,1.2fr)]">
        {days.map((d) => {
          const tasks = data.tasks.filter((t) => t.plannedDate === d);
          const minutes = tasks.filter((t) => t.status !== 'done').reduce((s, t) => s + (t.estimateMinutes ?? 0), 0);
          const isToday = d === data.today;
          return (
            <section
              key={d}
              aria-labelledby={`day-${d}`}
              data-testid={`day-${d}`}
              {...zone(d, d)}
              className={cn(
                'flex min-h-32 flex-col gap-2 rounded-xl border bg-muted/40 p-2',
                isToday && 'border-primary/60 bg-accent/40',
                over === d && 'ring-2 ring-ring',
              )}
            >
              <div className="flex items-center justify-between px-1">
                <h2 id={`day-${d}`} className={cn('text-sm font-semibold capitalize', isToday && 'text-primary')}>
                  {formatShort(d)}{isToday ? ' · hoje' : ''}
                </h2>
                <Button variant="ghost" size="icon-sm" onClick={() => setCreateFor(d)} aria-label={`Nova tarefa em ${formatShort(d)}`}>
                  <LuPlus />
                </Button>
              </div>
              <p className="px-1 text-xs text-muted-foreground">{tasks.length} tarefa(s) · {formatMinutes(minutes)}</p>
              {tasks.map((t) => (
                <TaskCard key={t.id} task={t} today={data.today} variant="compact" draggable onDragStart={dragStart(t)} actions={actions} />
              ))}
            </section>
          );
        })}
        <section
          aria-labelledby="unplanned-title"
          data-testid="unplanned"
          {...zone('none', null)}
          className={cn('flex min-h-32 flex-col gap-2 rounded-xl border border-dashed p-2', over === 'none' && 'ring-2 ring-ring')}
        >
          <div className="flex items-center justify-between px-1">
            <h2 id="unplanned-title" className="text-sm font-semibold">Sem data ({data.unplanned.length})</h2>
            <Button variant="ghost" size="icon-sm" onClick={() => setCreateFor(null)} aria-label="Nova tarefa sem data">
              <LuPlus />
            </Button>
          </div>
          {data.unplanned.length === 0 && <p className="px-1 text-xs text-muted-foreground">Todas as tarefas abertas têm data.</p>}
          {data.unplanned.map((t) => (
            <TaskCard key={t.id} task={t} today={data.today} variant="compact" draggable onDragStart={dragStart(t)} actions={actions} />
          ))}
        </section>
      </div>
      <CreateTaskDialog open={createFor !== undefined} onClose={() => setCreateFor(undefined)} defaultDate={createFor ?? null} />
    </div>
  );
}
