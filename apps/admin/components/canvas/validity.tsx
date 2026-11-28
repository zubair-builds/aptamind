'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * Fields that keep text they could not turn into a value (invalid JSON, "0.5x" in a number box) report
 * themselves here, so the canvas can refuse to register or export while the config on screen and the
 * config that would be sent disagree. Without a provider (component tests) reporting does nothing.
 */
interface Registry {
  set(id: string, invalid: boolean): void;
}

const Ctx = createContext<Registry | null>(null);

export function InvalidFieldsProvider({
  onChange,
  children,
}: {
  onChange: (count: number) => void;
  children: ReactNode;
}) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const registry = useMemo<Registry>(
    () => ({
      set(id, invalid) {
        setIds((prev) => {
          if (prev.has(id) === invalid) return prev;
          const next = new Set(prev);
          if (invalid) next.add(id);
          else next.delete(id);
          return next;
        });
      },
    }),
    [],
  );
  const notify = useRef(onChange);
  notify.current = onChange;
  useEffect(() => notify.current(ids.size), [ids]);
  return <Ctx.Provider value={registry}>{children}</Ctx.Provider>;
}

/** Report whether the field `id` currently holds text that is not committed. Cleared on unmount. */
export function useReportInvalid(id: string, invalid: boolean): void {
  const registry = useContext(Ctx);
  useEffect(() => {
    registry?.set(id, invalid);
    return () => registry?.set(id, false);
  }, [registry, id, invalid]);
}
