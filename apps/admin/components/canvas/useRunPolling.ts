'use client';

import { useEffect, useState } from 'react';
import {
  applyDetail,
  applyPollError,
  isTerminalRun,
  pollDelay,
  startView,
  type RunDetailLike,
  type RunView,
} from '@/lib/canvas/run';

export interface RunStart {
  runId: string;
  workflowKey: string;
  state: string;
}

/**
 * Follows one started run: `GET /api/runs/:id` right away, then on the delay `pollDelay` gives, until the
 * run is over. Nothing is fetched while the tab is hidden (it polls again as soon as it is shown). A new
 * run replaces the old one, and an answer for an older run is ignored. Returns null with no run.
 */
export function useRunPolling(start: RunStart | null): RunView | null {
  const [view, setView] = useState<RunView | null>(null);
  const runId = start?.runId;
  const workflowKey = start?.workflowKey;
  const initialState = start?.state;

  useEffect(() => {
    if (runId === undefined || workflowKey === undefined) {
      setView(null);
      return;
    }
    let current = startView(runId, workflowKey, initialState ?? 'PENDING', Date.now());
    setView(current);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctl: AbortController | undefined;
    let stopped = false;
    let inFlight = false;

    const schedule = () => {
      const delay = pollDelay(current);
      if (delay === null || stopped) return;
      timer = setTimeout(poll, delay);
    };

    async function poll() {
      timer = undefined;
      if (stopped || isTerminalRun(current.state)) return;
      if (document.hidden || inFlight) return; // resumes on visibilitychange
      inFlight = true;
      ctl = new AbortController();
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(runId!)}`, { signal: ctl.signal });
        if (stopped) return;
        if (!res.ok) current = applyPollError(current, `Couldn't read the run (${res.status})`, res.status);
        else current = applyDetail(current, (await res.json()) as RunDetailLike, Date.now());
      } catch (e) {
        if (stopped || (e instanceof DOMException && e.name === 'AbortError')) return;
        current = applyPollError(current, e instanceof Error ? e.message : "Couldn't read the run");
      }
      inFlight = false;
      if (stopped) return;
      setView(current);
      schedule();
    }

    const onVisible = () => {
      if (document.hidden || stopped || inFlight || timer !== undefined || isTerminalRun(current.state))
        return;
      void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      ctl?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [runId, workflowKey, initialState]);

  return start && view?.runId === start.runId ? view : null;
}
