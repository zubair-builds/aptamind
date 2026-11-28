import type { RunInputRow } from './start';

/**
 * Save & Run: the pure parts. The state of one started run as the canvas shows it (polled from
 * `GET /api/runs/:id`), when polling stops, when to say that no worker seems to be taking the run, and
 * how the run-input form's text becomes the `input` the run is started with.
 */

export const TERMINAL_RUN_STATES = ['COMPLETED', 'FAILED', 'CANCELLED'] as const;
export const isTerminalRun = (state: string): boolean =>
  (TERMINAL_RUN_STATES as readonly string[]).includes(state);

/** The part of `GET /api/runs/:id` the canvas reads. */
export interface RunDetailLike {
  run: { state: string; failedNodeIds?: string[] };
  nodes: Array<{ nodeId: string; nodeRun?: { state: string; error?: { message?: string } | null } }>;
}

export interface RunView {
  runId: string;
  workflowKey: string;
  state: string;
  /** Node id → node run state, for the overlay on the canvas. */
  nodes: Record<string, string>;
  /** Node id → error message of a failed step. */
  errors: Record<string, string>;
  failedNodeIds: string[];
  startedAt: number;
  /** When the run or one of its steps last changed state. */
  lastProgressAt: number;
  polls: number;
  /** Set while the last poll failed; cleared by the next good one. */
  pollError?: string;
  /** Polls that failed in a row. */
  failures: number;
  /** Set when polling stopped because the run stayed unreadable. */
  gaveUp?: boolean;
}

export function startView(runId: string, workflowKey: string, state: string, now: number): RunView {
  return {
    runId,
    workflowKey,
    state,
    nodes: {},
    errors: {},
    failedNodeIds: [],
    startedAt: now,
    lastProgressAt: now,
    polls: 0,
    failures: 0,
  };
}

/** Fold one poll into the view. A run that reached a terminal state is not changed by a late poll of an older state. */
export function applyDetail(prev: RunView, detail: RunDetailLike, now: number): RunView {
  if (isTerminalRun(prev.state) && !isTerminalRun(detail.run.state)) return prev;
  const nodes: Record<string, string> = {};
  const errors: Record<string, string> = {};
  for (const n of detail.nodes) {
    if (!n.nodeRun) continue;
    nodes[n.nodeId] = n.nodeRun.state;
    const message = n.nodeRun.error?.message;
    if (message) errors[n.nodeId] = message;
  }
  const changed = detail.run.state !== prev.state || JSON.stringify(nodes) !== JSON.stringify(prev.nodes);
  return {
    ...prev,
    state: detail.run.state,
    nodes,
    errors,
    failedNodeIds: detail.run.failedNodeIds ?? [],
    lastProgressAt: changed ? now : prev.lastProgressAt,
    polls: prev.polls + 1,
    pollError: undefined,
    failures: 0,
  };
}

/** How many reads in a row may fail before polling stops: a run that is not there is given up on sooner. */
export const MAX_FAILURES = 8;
export const MAX_NOT_FOUND = 3;

export function applyPollError(prev: RunView, message: string, status?: number): RunView {
  const failures = prev.failures + 1;
  const gaveUp = failures >= (status === 404 ? MAX_NOT_FOUND : MAX_FAILURES);
  return {
    ...prev,
    polls: prev.polls + 1,
    failures,
    pollError: gaveUp
      ? status === 404
        ? "This run can't be found any more. Stopped checking it."
        : `Couldn't read this run after ${failures} tries (${message}). Stopped checking it.`
      : message,
    gaveUp: gaveUp || undefined,
  };
}

/**
 * Milliseconds until the next poll; null when the run is over or polling gave up. Slower once it has run
 * for a while, and slower again (up to 30 s) while reads keep failing.
 */
export function pollDelay(view: RunView): number | null {
  if (isTerminalRun(view.state) || view.gaveUp) return null;
  const base = view.polls < 10 ? 1500 : 4000;
  return view.failures === 0 ? base : Math.min(base * 2 ** view.failures, 30_000);
}

export const WORKER_HINT_AFTER_MS = 20_000;

/**
 * A run that has not moved for a while and has not started any step: most likely nothing is consuming
 * the queues. (A long-running step is not this: it has a RUNNING node.)
 */
export function needsWorkerHint(view: RunView, now: number): boolean {
  if (isTerminalRun(view.state)) return false;
  if (now - view.lastProgressAt < WORKER_HINT_AFTER_MS) return false;
  return !Object.values(view.nodes).some((s) => s !== 'QUEUED');
}

// ---- Run input form -----------------------------------------------------------------------------

export type RunInputResult =
  { ok: true; input: Record<string, unknown> } | { ok: false; errors: Record<string, string> };

/**
 * The text of each run-input field → the typed input. Empty optional fields are left out; an empty
 * required field, a bad number or bad JSON is an error under that field's name.
 */
export function buildRunInput(
  rows: readonly RunInputRow[] | undefined,
  values: Readonly<Record<string, string>>,
): RunInputResult {
  const input: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const last = new Map<string, RunInputRow>();
  for (const r of rows ?? []) if (r.name !== '') last.set(r.name, r);
  for (const [name, row] of last) {
    const text = (values[name] ?? '').trim();
    if (row.type === 'boolean') {
      // A checkbox always has a value; "" means untouched.
      if (text === '') {
        if (row.required) input[name] = false;
        continue;
      }
      input[name] = text === 'true';
      continue;
    }
    if (text === '') {
      if (row.required) errors[name] = 'This is required.';
      continue;
    }
    if (row.type === 'string') input[name] = values[name];
    else if (row.type === 'number' || row.type === 'integer') {
      const n = Number(text);
      if (!Number.isFinite(n)) errors[name] = 'Enter a number.';
      else if (row.type === 'integer' && !Number.isInteger(n)) errors[name] = 'Enter a whole number.';
      else input[name] = n;
    } else {
      try {
        const v = JSON.parse(text) as unknown;
        const isArray = Array.isArray(v);
        const isObject = typeof v === 'object' && v !== null && !isArray;
        if (row.type === 'array' && !isArray) errors[name] = 'Enter a JSON list, like [1, 2].';
        else if (row.type === 'object' && !isObject) errors[name] = 'Enter a JSON object, like {"a": 1}.';
        else input[name] = v;
      } catch {
        errors[name] = 'Not valid JSON.';
      }
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, input };
}
