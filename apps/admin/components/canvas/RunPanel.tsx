'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { StatusBadge } from '@/components/Badge';
import { isTerminalRun, needsWorkerHint, type RunView } from '@/lib/canvas/run';
import type { RunInputRow } from '@/lib/canvas/start';
import s from './editors.module.css';
import r from './runpanel.module.css';

const STATE_TEXT: Record<string, string> = {
  PENDING: 'Run queued',
  RUNNING: 'Run in progress',
  WAITING: 'Run waiting',
  CANCELLING: 'Run cancelling',
  COMPLETED: 'Run completed',
  FAILED: 'Run failed',
  CANCELLED: 'Run cancelled',
};

function InputField({
  row,
  id,
  value,
  error,
  onChange,
}: {
  row: RunInputRow;
  id: string;
  value: string;
  error?: string;
  onChange: (text: string) => void;
}) {
  const errId = `${id}-error`;
  const helpId = `${id}-help`;
  const describedBy = [row.description ? helpId : null, error ? errId : null].filter(Boolean).join(' ');
  const common = {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy || undefined,
  } as const;
  return (
    <div className={s.cell}>
      {row.type === 'boolean' ? (
        <label className={s.checkRow} htmlFor={id}>
          <input
            {...common}
            type="checkbox"
            checked={value === 'true'}
            onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
          />
          {row.name}
          {row.required ? ' (required)' : ''}: Yes
        </label>
      ) : (
        <>
          <label htmlFor={id}>
            {row.name}
            {row.required ? ' (required)' : ''}
          </label>
          {row.type === 'array' || row.type === 'object' ? (
            <textarea
              {...common}
              className={s.code}
              rows={3}
              spellCheck={false}
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
          ) : (
            <input
              {...common}
              type="text"
              inputMode={row.type === 'string' ? undefined : 'decimal'}
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </>
      )}
      {row.description && (
        <span id={helpId} className={s.help}>
          {row.description}
        </span>
      )}
      {error && (
        <p id={errId} className={s.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Below the canvas: the values a run starts with (the Start node's run input) and, once a run was
 * started, where it is: its state (announced politely), links to it, and the state of each step.
 */
export function RunPanel({
  view,
  rows,
  values,
  onValues,
  errors,
  labels,
}: {
  view: RunView | null;
  rows: RunInputRow[];
  values: Record<string, string>;
  onValues: (next: Record<string, string>) => void;
  errors: Record<string, string>;
  labels: Record<string, string>;
}) {
  const named = [...new Map(rows.filter((x) => x.name !== '').map((x) => [x.name, x])).values()];
  const live = view !== null && !isTerminalRun(view.state);
  const [now, setNow] = useState(() => Date.now());
  const root = useRef<HTMLElement>(null);
  const runId = view?.runId;
  // A new run starts below the canvas: bring where it is into view.
  useEffect(() => {
    if (runId) root.current?.scrollIntoView?.({ block: 'nearest' });
  }, [runId]);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [live, view?.runId]);

  return (
    <section ref={root} aria-label="Run" className={r.panel}>
      <h2 className={r.title}>Run</h2>
      {named.length > 0 && (
        <fieldset className={r.inputs}>
          <legend className={s.legend}>Run input</legend>
          {named.map((row) => (
            <InputField
              key={row.name}
              id={`run-input-${row.name}`}
              row={row}
              value={values[row.name] ?? ''}
              error={errors[row.name]}
              onChange={(text) => onValues({ ...values, [row.name]: text })}
            />
          ))}
        </fieldset>
      )}
      {view ? (
        <>
          <div className={r.status} role="status" aria-live="polite">
            <span>{STATE_TEXT[view.state] ?? `Run ${view.state.toLowerCase()}`}</span>
            <StatusBadge value={view.state} />
          </div>
          <div className={r.links}>
            <Link href={`/runs/${view.runId}`}>Open run in Runs</Link>
            <Link href={`/workflows/${view.workflowKey}`}>View workflow</Link>
          </div>
          {Object.keys(view.nodes).length > 0 && (
            <ul className={r.steps} aria-label="Steps in this run">
              {Object.entries(view.nodes).map(([id, state]) => (
                <li key={id} className={r.step}>
                  <span className={r.stepHead}>
                    {labels[id] ?? id}
                    <StatusBadge value={state} />
                  </span>
                  {state === 'FAILED' && view.errors[id] && (
                    <p role="status" className={r.stepError}>
                      {view.errors[id]}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {view.pollError && (
            <p role="status" className={s.help}>
              {view.gaveUp ? view.pollError : "Couldn't refresh the run status. Trying again."}
            </p>
          )}
          {needsWorkerHint(view, now) && (
            <p role="status" className={s.help}>
              This run has not started yet. Check that a worker is running (pnpm dev:worker) and consuming the
              default, io, browser and ai queues.
            </p>
          )}
        </>
      ) : (
        named.length === 0 && (
          <p className={s.help}>
            Save &amp; Run saves this workflow and starts a run. Steps show their state here as it runs.
          </p>
        )
      )}
    </section>
  );
}
