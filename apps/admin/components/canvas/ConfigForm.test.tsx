// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { CanvasIssue, JsonSchema } from '@/lib/canvas/types';
import { ConfigForm } from './ConfigForm';

afterEach(cleanup);

type Config = Record<string, unknown>;

const schema: JsonSchema = {
  type: 'object',
  properties: {
    method: { type: 'string', enum: ['GET', 'POST'], description: 'HTTP method.' },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 60000 },
    storeArtifact: { type: 'boolean', default: true },
    name: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    scope: {
      type: 'object',
      properties: {
        allowedHosts: { type: 'array', items: { type: 'string' } },
        allowSubdomains: { type: 'boolean' },
      },
      required: ['allowedHosts'],
    },
    acceptStatus: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'number' } }] },
  },
  required: ['name'],
};

function Harness({
  initial,
  spy,
  issues = [],
  type = 'core.http_request',
  s = schema,
}: {
  initial: Config;
  spy: (c: Config) => void;
  issues?: CanvasIssue[];
  type?: string;
  s?: JsonSchema | undefined;
}) {
  const [config, setConfig] = useState(initial);
  return (
    <ConfigForm
      schema={s}
      capabilityType={type}
      config={config}
      capabilities={[]}
      issues={issues}
      onChange={(next) => {
        spy(next);
        setConfig(next);
      }}
    />
  );
}

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0] as Config;

describe('ConfigForm', () => {
  it('renders a typed control per schema kind and writes back through setConfigField', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'x', keepMe: 1 }} spy={spy} />);

    fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'POST' } });
    expect(last(spy)).toEqual({ name: 'x', keepMe: 1, method: 'POST' });
    fireEvent.change(screen.getByLabelText('Method'), { target: { value: '' } });
    expect('method' in last(spy)).toBe(false);

    fireEvent.change(screen.getByLabelText('Timeout ms'), { target: { value: '2500' } });
    expect(last(spy).timeoutMs).toBe(2500);
    fireEvent.change(screen.getByLabelText('Timeout ms'), { target: { value: '' } });
    expect('timeoutMs' in last(spy)).toBe(false);

    fireEvent.click(screen.getByLabelText('Store artifact'));
    expect(last(spy).storeArtifact).toBe(false);

    fireEvent.change(screen.getByLabelText('Name (required)'), { target: { value: 'feed' } });
    expect(last(spy).name).toBe('feed');
    expect(last(spy).keepMe).toBe(1);
  });

  it('accepts fractions and keeps text that is not a number out of the config', () => {
    const spy = vi.fn();
    const s: JsonSchema = {
      type: 'object',
      properties: {
        maxFailureRatio: { type: 'number', minimum: 0, maximum: 1 },
        timeoutMs: { type: 'integer', exclusiveMinimum: 0 },
      },
    };
    render(<Harness initial={{}} spy={spy} s={s} />);
    const ratio = screen.getByLabelText('Max failure ratio') as HTMLInputElement;
    fireEvent.change(ratio, { target: { value: '0.' } });
    expect(ratio.value).toBe('0.');
    fireEvent.change(ratio, { target: { value: '0.5' } });
    expect(last(spy).maxFailureRatio).toBe(0.5);
    const calls = spy.mock.calls.length;
    fireEvent.change(ratio, { target: { value: '0.5x' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/Enter a number/);
    const timeout = screen.getByLabelText('Timeout ms') as HTMLInputElement;
    fireEvent.change(timeout, { target: { value: '1.9' } });
    expect(last(spy).timeoutMs).toBeUndefined();
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Enter a whole number.');
  });

  it('marks required fields and shows the description as helper text', () => {
    render(<Harness initial={{}} spy={() => {}} />);
    expect(screen.getByLabelText('Name (required)')).toBeTruthy();
    expect(screen.getByText('HTTP method.')).toBeTruthy();
    expect(screen.getByLabelText('Method').getAttribute('aria-describedby')).toBeTruthy();
  });

  it('edits a list of strings', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'x', tags: ['a'] }} spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    expect(last(spy).tags).toEqual(['a', '']);
    fireEvent.change(screen.getByLabelText('Tags 2'), { target: { value: 'b' } });
    expect(last(spy).tags).toEqual(['a', 'b']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag 1' }));
    expect(last(spy).tags).toEqual(['b']);
  });

  it('edits a nested object group one level deep', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'x', scope: { allowedHosts: ['api.example.com'] } }} spy={spy} />);
    expect(screen.getByRole('group', { name: 'Scope' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Allow subdomains'));
    expect(last(spy).scope).toEqual({ allowedHosts: ['api.example.com'], allowSubdomains: true });
    fireEvent.change(screen.getByLabelText('Allowed hosts 1'), { target: { value: 'data.example.org' } });
    expect(last(spy).scope).toEqual({ allowedHosts: ['data.example.org'], allowSubdomains: true });
  });

  it('falls back to raw JSON for a union and does not commit invalid JSON', () => {
    const spy = vi.fn();
    render(<Harness initial={{ name: 'x' }} spy={spy} />);
    const box = screen.getByLabelText('Accept status');
    fireEvent.change(box, { target: { value: '[200, 404]' } });
    expect(last(spy).acceptStatus).toEqual([200, 404]);
    const calls = spy.mock.calls.length;
    fireEvent.change(box, { target: { value: '[200,' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);
    fireEvent.change(box, { target: { value: '' } });
    expect('acceptStatus' in last(spy)).toBe(false);
  });

  it('shows the server issues under the field they belong to', () => {
    render(
      <Harness
        initial={{ name: '' }}
        spy={() => {}}
        issues={[
          { path: 'nodes.2.config.name', message: 'Required', level: 'error', code: 'invalid_config' },
          {
            path: 'nodes.2.config.scope.allowedHosts',
            message: 'Add at least one host',
            level: 'error',
            code: 'x',
          },
        ]}
      />,
    );
    expect(screen.getByLabelText('Name (required)').getAttribute('aria-invalid')).toBe('true');
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts).toContain('Required');
    expect(alerts).toContain('Add at least one host');
  });

  it('uses the hand-built editors for Map Fields, Filter, If, Switch and For Each', () => {
    const cases: [string, JsonSchema, RegExp][] = [
      ['core.map_fields', { type: 'object', properties: { mapping: { type: 'object' } } }, /Add mapping/],
      ['core.filter', { type: 'object', properties: { conditions: { type: 'array' } } }, /Add condition/],
      ['core.if', { type: 'object', properties: { conditions: { type: 'array' } } }, /Add condition/],
      ['core.switch', { type: 'object', properties: { cases: { type: 'array' } } }, /Add case/],
    ];
    for (const [type, s, button] of cases) {
      const { unmount } = render(<Harness initial={{}} spy={() => {}} type={type} s={s} />);
      expect(screen.getByRole('button', { name: button })).toBeTruthy();
      unmount();
    }
    render(
      <Harness
        initial={{ body: { capability: { type: 'core.http_request', version: 1 }, config: {} } }}
        spy={() => {}}
        type="core.for_each"
        s={{ type: 'object', properties: { body: { type: 'object' } } }}
      />,
    );
    expect(screen.getByLabelText('A canvas workflow')).toBeTruthy();
  });

  it('edits the whole config as raw JSON when the schema has no properties', () => {
    const spy = vi.fn();
    render(<Harness initial={{ a: 1 }} spy={spy} s={{}} />);
    const box = screen.getByLabelText('Settings (JSON object)');
    fireEvent.change(box, { target: { value: '{"b":2}' } });
    expect(last(spy)).toEqual({ b: 2 });
    fireEvent.change(box, { target: { value: '' } });
    expect(last(spy)).toEqual({});
  });
});
