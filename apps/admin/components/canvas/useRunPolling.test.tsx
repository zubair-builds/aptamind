// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRunPolling, type RunStart } from './useRunPolling';

const detail = (state: string, nodeState: string) => ({
  run: { state },
  nodes: [{ nodeId: 'a', nodeRun: { state: nodeState } }],
});
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useRunPolling', () => {
  const start: RunStart = { runId: 'r1', workflowKey: 'k', state: 'PENDING' };

  it('returns null with no run', () => {
    const { result } = renderHook(() => useRunPolling(null));
    expect(result.current).toBeNull();
  });

  it('polls until the run is over, then stops', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok(detail('RUNNING', 'RUNNING')))
      .mockResolvedValueOnce(ok(detail('COMPLETED', 'COMPLETED')));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useRunPolling(start));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledWith('/api/runs/r1', expect.anything());
    expect(result.current?.state).toBe('RUNNING');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(result.current?.state).toBe('COMPLETED');
    expect(result.current?.nodes).toEqual({ a: 'COMPLETED' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps polling after a failed poll and flags it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce(ok(detail('RUNNING', 'RUNNING')));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useRunPolling(start));
    await act(async () => {});
    expect(result.current?.pollError).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(result.current?.pollError).toBeUndefined();
    expect(result.current?.state).toBe('RUNNING');
  });

  it('stops polling on unmount', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(detail('RUNNING', 'RUNNING')));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = renderHook(() => useRunPolling(start));
    await act(async () => {});
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not start a second request when the tab is shown while one is in flight', async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValue(ok(detail('RUNNING', 'RUNNING')));
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useRunPolling(start));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst(ok(detail('RUNNING', 'RUNNING')));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops after a few 404s and says so, instead of polling forever', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useRunPolling(start));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current?.gaveUp).toBe(true);
    expect(result.current?.pollError).toMatch(/can't be found any more/);
  });
});
