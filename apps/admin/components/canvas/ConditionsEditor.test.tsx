// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { Condition, SwitchCase } from '@/lib/canvas/editors';
import { ConditionsEditor, SwitchCasesEditor } from './ConditionsEditor';

afterEach(cleanup);

function Harness({ initial, spy }: { initial: Condition[]; spy: (c: Condition[]) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <ConditionsEditor
      value={value}
      issues={[]}
      onChange={(next) => {
        spy(next);
        setValue(next);
      }}
    />
  );
}

const last = <T,>(spy: ReturnType<typeof vi.fn>): T => spy.mock.calls.at(-1)?.[0] as T;

describe('ConditionsEditor', () => {
  it('adds a condition and removes one', () => {
    const spy = vi.fn();
    render(<Harness initial={[]} spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    expect(last(spy)).toEqual([{ path: '', op: 'eq', value: '' }]);
    fireEvent.change(screen.getByLabelText('Field path'), { target: { value: 'status' } });
    expect(last(spy)).toEqual([{ path: 'status', op: 'eq', value: '' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove condition on status' }));
    expect(last(spy)).toEqual([]);
    expect(screen.queryByLabelText('Field path')).toBeNull();
  });

  it('hides the value for operators that take none', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'email', op: 'eq', value: 'a' }]} spy={spy} />);
    expect(screen.getByLabelText('Value')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Operator'), { target: { value: 'exists' } });
    expect(last(spy)).toEqual([{ path: 'email', op: 'exists' }]);
    expect(screen.queryByLabelText('Value')).toBeNull();
  });

  it('commits a typed number and keeps invalid text out of the config', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'age', op: 'gt', value: 0 }]} spy={spy} />);
    const box = screen.getByLabelText('Value');
    fireEvent.change(box, { target: { value: '42' } });
    expect(last(spy)).toEqual([{ path: 'age', op: 'gt', value: 42 }]);
    const calls = spy.mock.calls.length;
    fireEvent.change(box, { target: { value: '4x' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/Enter a number/);
  });

  it('takes a JSON list for "is one of"', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'tier', op: 'eq', value: 'a' }]} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Operator'), { target: { value: 'in' } });
    expect(last(spy)).toEqual([{ path: 'tier', op: 'in', value: [] }]);
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '["a","b"]' } });
    expect(last(spy)).toEqual([{ path: 'tier', op: 'in', value: ['a', 'b'] }]);
    const calls = spy.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '[a' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/JSON list/);
  });

  it('can store null for equals and shows a stored null as JSON', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'x', op: 'eq', value: null }]} spy={spy} />);
    expect((screen.getByLabelText('Value type') as HTMLSelectElement).value).toBe('json');
    expect((screen.getByLabelText('Value') as HTMLInputElement).value).toBe('null');
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '{"a":1}' } });
    expect(last(spy)).toEqual([{ path: 'x', op: 'eq', value: { a: 1 } }]);
  });

  it('only commits a list for "is one of"', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'tier', op: 'in', value: [] }]} spy={spy} />);
    const calls = spy.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '{"a":1}' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'null' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/JSON list/);
  });

  it('switches an equals value between text, number and yes/no', () => {
    const spy = vi.fn();
    render(<Harness initial={[{ path: 'ok', op: 'eq', value: 'x' }]} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Value type'), { target: { value: 'boolean' } });
    expect(last(spy)).toEqual([{ path: 'ok', op: 'eq', value: true }]);
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'false' } });
    expect(last(spy)).toEqual([{ path: 'ok', op: 'eq', value: false }]);
    fireEvent.change(screen.getByLabelText('Value type'), { target: { value: 'number' } });
    expect(last(spy)).toEqual([{ path: 'ok', op: 'eq', value: 0 }]);
  });

  it('keeps its inputs mounted after the list changes from outside', () => {
    const one: Condition[] = [{ path: 'a', op: 'eq', value: '' }];
    const two: Condition[] = [...one, { path: 'b', op: 'eq', value: '' }];
    const { rerender } = render(<ConditionsEditor value={one} issues={[]} onChange={() => {}} />);
    rerender(<ConditionsEditor value={two} issues={[]} onChange={() => {}} />);
    const first = screen.getAllByLabelText('Field path')[0];
    rerender(<ConditionsEditor value={[...two]} issues={[]} onChange={() => {}} />);
    expect(screen.getAllByLabelText('Field path')[0]).toBe(first);
    expect(screen.getAllByLabelText('Field path')).toHaveLength(2);
  });

  it('shows the server issues for the field', () => {
    render(
      <ConditionsEditor
        value={[]}
        onChange={() => {}}
        issues={[
          {
            path: 'nodes.0.config.conditions',
            message: 'At least one condition is required',
            level: 'error',
            code: 'x',
          },
        ]}
      />,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/At least one condition/);
  });
});

describe('SwitchCasesEditor', () => {
  it('adds a case with a starter condition and edits its branch name', () => {
    const spy = vi.fn();
    function SwitchHarness() {
      const [value, setValue] = useState<SwitchCase[]>([]);
      return (
        <SwitchCasesEditor
          value={value}
          issues={[]}
          onChange={(next) => {
            spy(next);
            setValue(next);
          }}
        />
      );
    }
    render(<SwitchHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add case' }));
    expect(last(spy)).toEqual([{ branch: '', conditions: [{ path: '', op: 'eq', value: '' }] }]);
    fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'paid' } });
    fireEvent.change(screen.getByLabelText('Field path'), { target: { value: 'plan' } });
    expect(last(spy)).toEqual([{ branch: 'paid', conditions: [{ path: 'plan', op: 'eq', value: '' }] }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove case paid' }));
    expect(last(spy)).toEqual([]);
  });
});
