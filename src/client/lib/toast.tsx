import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { LuCircleCheck, LuTriangleAlert, LuX } from 'react-icons/lu';
import { cn } from './utils.ts';

type Kind = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  kind: Kind;
  message: string;
}

const Ctx = createContext<(kind: Kind, message: string) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  const push = useCallback((kind: Kind, message: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, kind, message }]);
    setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4000);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6 md:items-end" aria-live="polite" role="status">
        {toasts.map((t) => (
          <div
            key={t.id}
            data-testid={`toast-${t.kind}`}
            className={cn(
              'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border bg-card px-4 py-3 text-sm shadow-lg',
              t.kind === 'error' && 'border-destructive/40',
            )}
          >
            {t.kind === 'error' ? (
              <LuTriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <LuCircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            )}
            <p className="flex-1">{t.message}</p>
            <button className="text-muted-foreground hover:text-foreground" onClick={() => dismiss(t.id)} aria-label="Fechar aviso">
              <LuX className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  return useContext(Ctx);
}
