// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startView, type RunView } from '@/lib/canvas/run';
import { RunPanel } from './RunPanel';

afterEach(cleanup);

const view = (over: Partial<RunView> = {}): RunView => ({
  ...startView('run1', 'my-flow', 'RUNNING', Date.now()),
  ...over,
});
const base = { rows: [], values: {}, onValues: () => {}, errors: {}, labels: {} };

describe('RunPanel', () => {
  it('explains Save & Run before any run has started', () => {
    render(<RunPanel {...base} view={null} />);
    expect(screen.getByRole('region', { name: 'Run' })).toBeTruthy();
    expect(screen.getByText(/Save & Run saves this workflow/)).toBeTruthy();
  });

  it('renders typed run-input controls, reports edits and shows errors', () => {
    const onValues = vi.fn();
    render(
      <RunPanel
        {...base}
        view={null}
        onValues={onValues}
        values={{ url: 'x', n: '', ok: 'false' }}
        errors={{ url: 'Enter a valid URL.' }}
        rows={[
          { name: 'url', type: 'string', required: true },
          { name: 'n', type: 'number', required: false },
          { name: 'ok', type: 'boolean', required: false },
          { name: 'tags', type: 'array', required: false },
        ]}
      />,
    );
    fireEvent.change(screen.getByLabelText('url (required)'), { target: { value: 'https://a.test' } });
    expect(onValues).toHaveBeenCalledWith({ url: 'https://a.test', n: '', ok: 'false' });
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid URL.');
    expect(screen.getByLabelText('url (required)').getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(screen.getByLabelText(/^ok/));
    expect(onValues).toHaveBeenLastCalledWith({ url: 'x', n: '', ok: 'true' });
    expect(screen.getByLabelText('tags').tagName).toBe('TEXTAREA');
  });

  it('shows the run state politely, the links and each step with its state', () => {
    render(
      <RunPanel
        {...base}
        labels={{ csv: 'Parse CSV' }}
        view={view({
          state: 'FAILED',
          nodes: { csv: 'FAILED', b: 'SKIPPED' },
          errors: { csv: 'Provide exactly one of artifact or text' },
        })}
      />,
    );
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
    expect(screen.getByText('Run failed')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open run in Runs' }).getAttribute('href')).toBe('/runs/run1');
    expect(screen.getByRole('link', { name: 'View workflow' }).getAttribute('href')).toBe(
      '/workflows/my-flow',
    );
    expect(screen.getByText('Parse CSV')).toBeTruthy();
    expect(screen.getByText('Provide exactly one of artifact or text')).toBeTruthy();
  });

  it('says to check the worker only after 20 seconds without progress', () => {
    const old = Date.now() - 30_000;
    const { rerender } = render(<RunPanel {...base} view={view({ state: 'PENDING' })} />);
    expect(screen.queryByText(/worker/i)).toBeNull();
    rerender(<RunPanel {...base} view={view({ state: 'PENDING', startedAt: old, lastProgressAt: old })} />);
    expect(screen.getByText(/Check that a worker is running/)).toBeTruthy();
    rerender(<RunPanel {...base} view={view({ state: 'COMPLETED', startedAt: old, lastProgressAt: old })} />);
    expect(screen.queryByText(/worker/i)).toBeNull();
  });
});
