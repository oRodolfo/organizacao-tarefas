import { useState, type FormEvent } from 'react';
import { LuCalendarClock, LuCircleCheck, LuClock, LuInbox, LuPlus, LuTriangleAlert } from 'react-icons/lu';
import type { Priority, Task } from '../../shared/types.ts';
import { PRIORITIES, PRIORITY_LABEL } from '../../shared/types.ts';
import { formatMinutes, formatShort } from '../../shared/dates.ts';
import { api, invalidate, useQuery } from '../lib/api.ts';
import { useToast } from '../lib/toast.tsx';
import { Button, Card, EmptyState, ErrorState, Input, LoadingList, Select } from '../components/ui.tsx';
import { TaskCard, useTaskActions } from '../components/task-bits.tsx';
import { convertEstimate, estimateMinutes, type EstimateUnit } from '../lib/estimates.ts';

interface TodayData {
  today: string;
  timezone: string;
  planned: Task[];
  overdue: Task[];
  summary: { total: number; done: number; remainingMinutes: number; overdueCount: number; withoutEstimate: number };
}

function QuickAdd({ today }: { today: string }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [estimate, setEstimate] = useState('');
  const [estimateUnit, setEstimateUnit] = useState<EstimateUnit>('hours');
  const [priority, setPriority] = useState<Priority>('medium');
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await api('/api/tasks', {
        method: 'POST',
        body: { title: title.trim(), plannedDate: today, priority, estimateMinutes: estimateMinutes(estimate, estimateUnit) },
      });
      setTitle('');
      setEstimate('');
      toast('success', 'Tarefa adicionada para hoje.');
      invalidate();
    } catch (err) {
      toast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row" aria-label="Adicionar tarefa para hoje">
      <label htmlFor="quick-title" className="sr-only">Título da nova tarefa</label>
      <Input id="quick-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="O que você precisa fazer hoje?" maxLength={300} className="sm:flex-1" />
      <div className="flex flex-wrap gap-2">
        <label htmlFor="quick-est" className="sr-only">Estimativa em {estimateUnit === 'hours' ? 'horas' : 'minutos'}</label>
        <Input id="quick-est" type="number" min={0} max={estimateUnit === 'hours' ? 168 : 10080} step={estimateUnit === 'hours' ? 'any' : 1} inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} placeholder={estimateUnit === 'hours' ? 'ex.: 1,5' : 'ex.: 90'} className="w-24" />
        <label htmlFor="quick-est-unit" className="sr-only">Unidade da estimativa</label>
        <Select id="quick-est-unit" value={estimateUnit} onChange={(e) => {
          const unit = e.target.value as EstimateUnit;
          setEstimate(convertEstimate(estimate, estimateUnit, unit));
          setEstimateUnit(unit);
        }} className="w-28">
          <option value="hours">Horas</option>
          <option value="minutes">Minutos</option>
        </Select>
        <label htmlFor="quick-prio" className="sr-only">Prioridade</label>
        <Select id="quick-prio" value={priority} onChange={(e) => setPriority(e.target.value as Priority)} className="w-28 min-w-0">
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>
          ))}
        </Select>
        <Button type="submit" loading={saving} disabled={!title.trim()} className="max-sm:flex-1">
          <LuPlus aria-hidden /> Adicionar
        </Button>
      </div>
    </form>
  );
}

function Stat({ icon, label, value, testId }: { icon: React.ReactNode; label: string; value: string; testId: string }) {
  return (
    <Card className="flex items-center gap-3 p-4">
      <div className="rounded-lg bg-muted p-2 text-muted-foreground [&_svg]:size-5">{icon}</div>
      <div>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-lg font-semibold" data-testid={testId}>{value}</p>
      </div>
    </Card>
  );
}

export function TodayPage() {
  const { data, error, loading, reload } = useQuery<TodayData>('/api/today');
  const actions = useTaskActions();
  const toast = useToast();
  const [movingAll, setMovingAll] = useState(false);

  if (error && !data) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return <div className="flex flex-col gap-4"><h1 className="text-2xl font-semibold">Hoje</h1>{loading && <LoadingList rows={5} label="Carregando tarefas de hoje" />}</div>;

  const { today, summary, planned, overdue } = data;
  const pct = summary.total ? Math.round((summary.done / summary.total) * 100) : 0;

  const moveAllToToday = async () => {
    setMovingAll(true);
    try {
      for (const t of overdue) await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: { plannedDate: today } });
      toast('success', `${overdue.length} pendência(s) reagendada(s) para hoje.`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setMovingAll(false);
      invalidate();
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground" data-testid="today-date">
          {formatShort(today)} · fuso {data.timezone}
        </p>
        <h1 className="text-2xl font-semibold">Meu dia</h1>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<LuCircleCheck />} label="Concluídas hoje" value={`${summary.done} de ${summary.total}`} testId="stat-done" />
        <Stat icon={<LuClock />} label="Tempo estimado restante" value={formatMinutes(summary.remainingMinutes)} testId="stat-remaining" />
        <Stat icon={<LuTriangleAlert />} label="Pendências anteriores" value={String(summary.overdueCount)} testId="stat-overdue" />
        <Card className="flex flex-col justify-center gap-2 p-4">
          <p className="text-xs text-muted-foreground">Progresso do dia</p>
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progresso do dia">
            <div className="h-full rounded-full bg-success transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-sm font-medium">{pct}%</p>
        </Card>
      </div>

      <QuickAdd today={today} />

      {overdue.length > 0 && (
        <section aria-labelledby="overdue-title" className="flex flex-col gap-3" data-testid="overdue-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="overdue-title" className="flex items-center gap-2 font-semibold">
              <LuCalendarClock className="size-4 text-warning" aria-hidden />
              Pendências de dias anteriores ({overdue.length})
            </h2>
            <Button size="sm" variant="outline" onClick={moveAllToToday} loading={movingAll}>
              Trazer todas para hoje
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Nada é reagendado automaticamente: escolha trazer para hoje ou outra data.</p>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {overdue.map((t) => (
              <TaskCard key={t.id} task={t} today={today} actions={actions} />
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="planned-title" className="flex flex-col gap-3">
        <h2 id="planned-title" className="font-semibold">Planejadas para hoje ({planned.length})</h2>
        {summary.withoutEstimate > 0 && (
          <p className="text-xs text-muted-foreground">{summary.withoutEstimate} tarefa(s) sem estimativa não entram no tempo restante.</p>
        )}
        {planned.length === 0 ? (
          <EmptyState icon={<LuInbox />} title="Nada planejado para hoje">
            Adicione uma tarefa acima ou distribua tarefas na tela de Planejamento.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2" data-testid="today-list">
            {planned.map((t) => (
              <TaskCard key={t.id} task={t} today={today} actions={actions} showPlanned={false} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
