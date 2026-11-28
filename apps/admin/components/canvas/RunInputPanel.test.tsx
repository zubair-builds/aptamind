// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { RunInputRow } from '@/lib/canvas/start';
import { RunInputPanel } from './RunInputPanel';

afterEach(cleanup);

function Harness({ initial = [], spy }: { initial?: RunInputRow[]; spy: (r: RunInputRow[]) => void }) {
  const [rows, setRows] = useState(initial);
  return (
    <RunInputPanel
      rows={rows}
      onChange={(next) => {
        spy(next);
        setRows(next);
      }}
    />
  );
}
const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0];

describe('RunInputPanel', () => {
  it('shows the empty state', () => {
    render(<Harness spy={vi.fn()} />);
    expect(screen.getByText(/No run input yet/)).toBeTruthy();
    expect(screen.getByText(/Each input becomes a field of the run form/)).toBeTruthy();
  });

  it('adds a row, keeps it blank, and edits name, type, description and required', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add input' }));
    expect(last(spy)).toEqual([{ name: '', type: 'string', required: false }]);
    expect(screen.getAllByLabelText('Name')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'limit' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'integer' } });
    fireEvent.click(screen.getByLabelText('Required'));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'How many' } });
    expect(last(spy)).toEqual([{ name: 'limit', type: 'integer', required: true, description: 'How many' }]);
    expect((screen.getByLabelText('Type') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      'Whole number',
    );
  });

  it('shows rows from the template and removes one', () => {
    const spy = vi.fn();
    render(
      <Harness
        spy={spy}
        initial={[
          { name: 'url', type: 'string', required: true },
          { name: 'n', type: 'number', required: false },
        ]}
      />,
    );
    expect(screen.getAllByLabelText('Name')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Remove input url' }));
    expect(last(spy)).toEqual([{ name: 'n', type: 'number', required: false }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove input n' }));
    expect(screen.getByText(/No run input yet/)).toBeTruthy();
  });

  it('calls out duplicate and unusable names', () => {
    render(
      <Harness
        spy={vi.fn()}
        initial={[
          { name: 'a', type: 'string', required: false },
          { name: 'a', type: 'string', required: false },
          { name: 'b.c', type: 'string', required: false },
        ]}
      />,
    );
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts.some((t) => t?.includes('More than one input is named a'))).toBe(true);
    expect(alerts.some((t) => t?.includes(`"b.c" can't be used as a name`))).toBe(true);
  });

  it('takes rows that change from outside', () => {
    const { rerender } = render(<RunInputPanel rows={[]} onChange={() => {}} />);
    rerender(<RunInputPanel rows={[{ name: 'x', type: 'boolean', required: false }]} onChange={() => {}} />);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('x');
  });
});
