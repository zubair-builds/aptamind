// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MapFieldsEditor } from './MapFieldsEditor';

afterEach(cleanup);

function Harness({ initial, spy }: { initial?: unknown; spy: (m: Record<string, unknown>) => void }) {
  const [value, setValue] = useState<unknown>(initial);
  return (
    <MapFieldsEditor
      value={value}
      issues={[]}
      onChange={(next) => {
        spy(next);
        setValue(next);
      }}
    />
  );
}

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0];

describe('MapFieldsEditor', () => {
  it('shows the empty state and rows from the mapping', () => {
    const { rerender } = render(<MapFieldsEditor value={undefined} issues={[]} onChange={() => {}} />);
    expect(screen.getByText(/No fields mapped yet/)).toBeTruthy();
    rerender(<MapFieldsEditor value={{ name: 'full_name' }} issues={[]} onChange={() => {}} />);
    expect((screen.getByLabelText('Target field') as HTMLInputElement).value).toBe('name');
    expect((screen.getByLabelText('Source path') as HTMLInputElement).value).toBe('full_name');
  });

  it('adds a row, keeps it while blank, and emits a plain string path', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add mapping' }));
    expect(screen.getAllByLabelText('Target field')).toHaveLength(1);
    expect(last(spy)).toEqual({});
    fireEvent.change(screen.getByLabelText('Target field'), { target: { value: 'city' } });
    fireEvent.change(screen.getByLabelText('Source path'), { target: { value: 'address.city' } });
    expect(last(spy)).toEqual({ city: 'address.city' });
  });

  it('renames a target without losing the source path', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'full_name' }} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Target field'), { target: { value: 'title' } });
    expect(last(spy)).toEqual({ title: 'full_name' });
  });

  it('uses the object form once a transform is chosen, and back to a string when cleared', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'full_name' }} spy={spy} />);
    expect(screen.getByText('Transforms (0)')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Trim'));
    expect(last(spy)).toEqual({ name: { path: 'full_name', transforms: ['trim'] } });
    expect(screen.getByText('Transforms (1)')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Trim'));
    expect(last(spy)).toEqual({ name: 'full_name' });
  });

  it('keeps the order in which transforms were chosen', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: { path: 'n', transforms: ['upper', 'lower'] } }} spy={spy} />);
    fireEvent.click(screen.getByLabelText('Trim'));
    expect(last(spy)).toEqual({ name: { path: 'n', transforms: ['upper', 'lower', 'trim'] } });
    expect(screen.getByText(/Applied in this order: Uppercase, Lowercase, Trim/)).toBeTruthy();
  });

  it('sets a JSON default and refuses invalid JSON', () => {
    const spy = vi.fn();
    render(<Harness initial={{ n: 'count' }} spy={spy} />);
    const box = screen.getByLabelText('Default (JSON)');
    fireEvent.change(box, { target: { value: '0' } });
    expect(last(spy)).toEqual({ n: { path: 'count', transforms: [], default: 0 } });
    const calls = spy.mock.calls.length;
    fireEvent.change(box, { target: { value: '{oops' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);
  });

  it('removes a mapping', () => {
    const spy = vi.fn();
    render(<Harness initial={{ a: 'x', b: 'y' }} spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove mapping for a' }));
    expect(last(spy)).toEqual({ b: 'y' });
    expect(screen.getAllByLabelText('Target field')).toHaveLength(1);
  });

  it('flags two rows with the same target', () => {
    const spy = vi.fn();
    render(<Harness initial={{ a: 'x' }} spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add mapping' }));
    fireEvent.change(screen.getAllByLabelText('Target field')[1]!, { target: { value: 'a' } });
    expect(screen.getByRole('alert').textContent).toMatch(/More than one row maps to a/);
  });

  it('takes a mapping that changed from outside', () => {
    const { rerender } = render(<MapFieldsEditor value={{ a: 'x' }} issues={[]} onChange={() => {}} />);
    rerender(<MapFieldsEditor value={{ z: 'q' }} issues={[]} onChange={() => {}} />);
    expect((screen.getByLabelText('Target field') as HTMLInputElement).value).toBe('z');
  });
});
