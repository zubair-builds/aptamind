import { describe, expect, it } from 'vitest';
import {
  WORKER_HINT_AFTER_MS,
  applyDetail,
  applyPollError,
  MAX_FAILURES,
  MAX_NOT_FOUND,
  buildRunInput,
  isTerminalRun,
  needsWorkerHint,
  pollDelay,
  startView,
} from './run';

const detail = (state: string, nodes: Array<[string, string, string?]> = [], failed: string[] = []) => ({
  run: { state, failedNodeIds: failed },
  nodes: nodes.map(([nodeId, s, message]) => ({
    nodeId,
    nodeRun: { state: s, error: message ? { message } : null },
  })),
});

describe('run view', () => {
  const t0 = 1_000;
  it('starts pending and takes node states, errors and failures from each poll', () => {
    let v = startView('r1', 'canvas.x', 'PENDING', t0);
    expect(v).toMatchObject({ state: 'PENDING', polls: 0, nodes: {} });
    v = applyDetail(
      v,
      detail('RUNNING', [
        ['a', 'COMPLETED'],
        ['b', 'RUNNING'],
      ]),
      t0 + 2000,
    );
    expect(v).toMatchObject({
      state: 'RUNNING',
      nodes: { a: 'COMPLETED', b: 'RUNNING' },
      polls: 1,
      lastProgressAt: t0 + 2000,
    });
    v = applyDetail(
      v,
      detail(
        'FAILED',
        [
          ['a', 'COMPLETED'],
          ['b', 'FAILED', 'Boom'],
        ],
        ['b'],
      ),
      t0 + 4000,
    );
    expect(v).toMatchObject({ state: 'FAILED', errors: { b: 'Boom' }, failedNodeIds: ['b'] });
  });

  it('keeps the time of the last change when a poll brings nothing new', () => {
    const v1 = applyDetail(startView('r', 'k', 'PENDING', 0), detail('RUNNING', [['a', 'RUNNING']]), 100);
    const v2 = applyDetail(v1, detail('RUNNING', [['a', 'RUNNING']]), 5000);
    expect(v2.lastProgressAt).toBe(100);
    expect(v2.polls).toBe(2);
  });

  it('does not go back from a terminal state when a late answer is older', () => {
    const done = applyDetail(
      startView('r', 'k', 'PENDING', 0),
      detail('COMPLETED', [['a', 'COMPLETED']]),
      10,
    );
    expect(applyDetail(done, detail('RUNNING', [['a', 'RUNNING']]), 20)).toBe(done);
  });

  it('records a failed poll and clears it with the next good one', () => {
    const bad = applyPollError(startView('r', 'k', 'PENDING', 0), 'Network error');
    expect(bad.pollError).toBe('Network error');
    expect(applyDetail(bad, detail('RUNNING'), 5).pollError).toBeUndefined();
  });

  it('backs off while reads keep failing, then gives up with a clear message', () => {
    let v = startView('r', 'k', 'RUNNING', 0);
    const delays: Array<number | null> = [];
    for (let i = 0; i < MAX_FAILURES - 1; i += 1) {
      v = applyPollError(v, 'Network error', 500);
      delays.push(pollDelay(v));
    }
    expect(v.gaveUp).toBeUndefined();
    expect(delays).toEqual([3000, 6000, 12000, 24000, 30000, 30000, 30000]);
    v = applyPollError(v, 'Network error', 500);
    expect(v.gaveUp).toBe(true);
    expect(v.pollError).toMatch(/after 8 tries .* Stopped checking/);
    expect(pollDelay(v)).toBeNull();
  });

  it('gives up sooner on a run that cannot be found', () => {
    let v = startView('r', 'k', 'PENDING', 0);
    for (let i = 0; i < MAX_NOT_FOUND - 1; i += 1) v = applyPollError(v, 'x', 404);
    expect(v.gaveUp).toBeUndefined();
    v = applyPollError(v, 'x', 404);
    expect(v.gaveUp).toBe(true);
    expect(v.pollError).toBe("This run can't be found any more. Stopped checking it.");
    expect(pollDelay(v)).toBeNull();
  });

  it('a good read resets the failure count', () => {
    let v = applyPollError(startView('r', 'k', 'PENDING', 0), 'x', 500);
    v = applyDetail(v, detail('RUNNING'), 5);
    expect(v.failures).toBe(0);
    expect(pollDelay(v)).toBe(1500);
  });

  it('stops polling at a terminal state and slows down later', () => {
    for (const s of ['COMPLETED', 'FAILED', 'CANCELLED']) expect(isTerminalRun(s)).toBe(true);
    for (const s of ['PENDING', 'RUNNING', 'WAITING', 'CANCELLING']) expect(isTerminalRun(s)).toBe(false);
    const v = startView('r', 'k', 'PENDING', 0);
    expect(pollDelay(v)).toBe(1500);
    expect(pollDelay({ ...v, polls: 30 })).toBe(4000);
    expect(pollDelay({ ...v, state: 'COMPLETED' })).toBeNull();
  });

  it('hints at a missing worker only for a run that has not started any step for a while', () => {
    const v = startView('r', 'k', 'PENDING', 0);
    expect(needsWorkerHint(v, WORKER_HINT_AFTER_MS - 1)).toBe(false);
    expect(needsWorkerHint(v, WORKER_HINT_AFTER_MS)).toBe(true);
    expect(needsWorkerHint({ ...v, nodes: { a: 'QUEUED' } }, WORKER_HINT_AFTER_MS)).toBe(true);
    expect(needsWorkerHint({ ...v, state: 'RUNNING', nodes: { a: 'RUNNING' } }, WORKER_HINT_AFTER_MS)).toBe(
      false,
    );
    expect(needsWorkerHint({ ...v, state: 'COMPLETED' }, WORKER_HINT_AFTER_MS * 5)).toBe(false);
  });
});

describe('buildRunInput', () => {
  const rows = [
    { name: 'url', type: 'string' as const, required: true },
    { name: 'limit', type: 'integer' as const, required: false },
    { name: 'ratio', type: 'number' as const, required: false },
    { name: 'dry', type: 'boolean' as const, required: false },
    { name: 'tags', type: 'array' as const, required: false },
    { name: 'opts', type: 'object' as const, required: false },
  ];

  it('types each field and leaves empty optional ones out', () => {
    expect(
      buildRunInput(rows, {
        url: 'https://a.example',
        limit: '3',
        ratio: '0.5',
        dry: 'true',
        tags: '["a"]',
        opts: '{"b":1}',
      }),
    ).toEqual({
      ok: true,
      input: { url: 'https://a.example', limit: 3, ratio: 0.5, dry: true, tags: ['a'], opts: { b: 1 } },
    });
    expect(buildRunInput(rows, { url: 'u' })).toEqual({ ok: true, input: { url: 'u' } });
  });

  it('reports a missing required field, bad numbers and bad JSON under their names', () => {
    const res = buildRunInput(rows, { limit: '2.5', ratio: 'x', tags: '{}', opts: '[1]' });
    expect(res).toEqual({
      ok: false,
      errors: {
        url: 'This is required.',
        limit: 'Enter a whole number.',
        ratio: 'Enter a number.',
        tags: 'Enter a JSON list, like [1, 2].',
        opts: 'Enter a JSON object, like {"a": 1}.',
      },
    });
    expect(buildRunInput(rows, { url: 'u', tags: '[' })).toMatchObject({
      ok: false,
      errors: { tags: 'Not valid JSON.' },
    });
  });

  it('keeps a string as typed (spaces and all) and ignores unnamed rows', () => {
    expect(
      buildRunInput(
        [
          { name: 'q', type: 'string', required: false },
          { name: '', type: 'string', required: true },
        ],
        { q: ' a b ' },
      ),
    ).toEqual({
      ok: true,
      input: { q: ' a b ' },
    });
    expect(buildRunInput(undefined, {})).toEqual({ ok: true, input: {} });
  });

  it('sends false for an untouched required yes/no', () => {
    expect(buildRunInput([{ name: 'ok', type: 'boolean', required: true }], {})).toEqual({
      ok: true,
      input: { ok: false },
    });
  });
});
