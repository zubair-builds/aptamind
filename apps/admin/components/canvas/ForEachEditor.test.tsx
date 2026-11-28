// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { CanvasCapability } from '@/lib/canvas/types';
import { ConfigForm } from './ConfigForm';

afterEach(cleanup);

const cap = (
  type: string,
  title: string,
  configSchema: CanvasCapability['configSchema'],
  inputSchema: CanvasCapability['inputSchema'] = {},
): CanvasCapability => ({
  type,
  version: 1,
  key: `${type}@1`,
  title,
  description: '',
  category: 'x',
  stage: 'enrich',
  tier: 'A',
  configSchema,
  inputSchema,
  outputSchema: {},
});

const capabilities = [
  cap(
    'core.http_request',
    'HTTP request',
    {
      type: 'object',
      properties: { method: { type: 'string', enum: ['GET', 'POST'] }, timeoutMs: { type: 'integer' } },
    },
    {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  ),
  cap('core.parse_json', 'Parse JSON', { type: 'object', properties: { recordsPath: { type: 'string' } } }),
  cap('core.if', 'If', { type: 'object', properties: {} }),
  cap('core.for_each', 'For each', { type: 'object', properties: {} }),
];

const forEachSchema = {
  type: 'object',
  properties: {
    body: { type: 'object' },
    concurrency: { type: 'integer', minimum: 1 },
  },
  required: ['body'],
};

type Config = Record<string, unknown>;

function Harness({
  initial,
  spy,
  issues = [],
  runInputSources = [],
}: {
  initial: Config;
  spy: (c: Config) => void;
  runInputSources?: Parameters<typeof ConfigForm>[0]['runInputSources'];
  issues?: Parameters<typeof ConfigForm>[0]['issues'];
}) {
  const [config, setConfig] = useState<Config>(initial);
  return (
    <ConfigForm
      schema={forEachSchema}
      capabilityType="core.for_each"
      config={config}
      capabilities={capabilities}
      issues={issues}
      runInputSources={runInputSources}
      onChange={(next) => {
        spy(next);
        setConfig(next);
      }}
    />
  );
}

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0] as Config;

describe('ForEachEditor (inside the For Each config form)', () => {
  const body = {
    capability: { type: 'core.http_request', version: 1 },
    config: { method: 'GET' },
    input: { $ref: 'item' },
  };

  it('offers steps but not control flow, and edits the step settings', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body }} spy={spy} />);
    const step = screen.getByLabelText('Step') as HTMLSelectElement;
    const options = [...step.options].map((o) => o.value);
    expect(options).toEqual(['core.http_request@1', 'core.parse_json@1']);
    fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'POST' } });
    expect(last(spy)).toEqual({ body: { ...body, config: { method: 'POST' } } });
  });

  it('resets the step settings when another step is chosen and keeps the input', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body: { ...body, retry: { attempts: 2 } } }} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'core.parse_json@1' } });
    const next = last(spy).body as Config;
    expect(next.capability).toEqual({ type: 'core.parse_json', version: 1 });
    expect(next.config).toEqual({});
    expect(next.input).toEqual({ $ref: 'item' });
    expect(next.retry).toEqual({ attempts: 2 });
  });

  it('switches to a canvas workflow and back, keeping the input', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body }} spy={spy} />);
    fireEvent.click(screen.getByLabelText('A canvas workflow'));
    expect(last(spy).body).toEqual({ workflow: { key: '' }, input: { $ref: 'item' } });
    fireEvent.change(screen.getByLabelText('Workflow key (required)'), {
      target: { value: 'canvas.enrich' },
    });
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: '3' } });
    expect(last(spy).body).toEqual({
      workflow: { key: 'canvas.enrich', version: 3 },
      input: { $ref: 'item' },
    });
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: '' } });
    expect(last(spy).body).toEqual({ workflow: { key: 'canvas.enrich' }, input: { $ref: 'item' } });
    fireEvent.click(screen.getByLabelText('A step'));
    expect((last(spy).body as Config).capability).toEqual({ type: 'core.http_request', version: 1 });
  });

  it('keeps retry and timeout when the body switches to a workflow', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body: { ...body, retry: { attempts: 2 }, timeoutMs: 9 } }} spy={spy} />);
    fireEvent.click(screen.getByLabelText('A canvas workflow'));
    expect(last(spy).body).toEqual({
      workflow: { key: '' },
      input: { $ref: 'item' },
      retry: { attempts: 2 },
      timeoutMs: 9,
    });
  });

  it('edits the per-item input as JSON and does not commit invalid JSON', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body }} spy={spy} />);
    const box = screen.getByLabelText('Input (JSON)');
    fireEvent.change(box, { target: { value: '{"url":{"$ref":"item.url"}}' } });
    expect((last(spy).body as Config).input).toEqual({ url: { $ref: 'item.url' } });
    const calls = spy.mock.calls.length;
    fireEvent.change(box, { target: { value: '{"url":' } });
    expect(spy.mock.calls.length).toBe(calls);
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);
  });

  it('binds the per-item input from the item, run input or a custom reference', () => {
    const spy = vi.fn();
    render(
      <Harness
        initial={{ body: { ...body, input: {} } }}
        spy={spy}
        runInputSources={[{ ref: 'run.input.token', label: 'token', group: 'Run input', optional: true }]}
      />,
    );
    const select = screen.getByLabelText('Url source') as HTMLSelectElement;
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Each item', 'Run input']);
    fireEvent.change(select, { target: { value: 'ref:item' } });
    expect((last(spy).body as Config).input).toEqual({ url: { $ref: 'item' } });
    fireEvent.change(select, { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Url reference'), { target: { value: 'item.link' } });
    expect((last(spy).body as Config).input).toEqual({ url: { $ref: 'item.link' } });
    expect(screen.getByText(/item\.<field>/)).toBeTruthy();
  });

  it('shows the issues of the per-item input under their field', () => {
    render(
      <Harness
        initial={{ body: { ...body, input: {} } }}
        spy={vi.fn()}
        issues={[
          {
            nodeId: 'n',
            path: 'nodes.0.config.body.input.url',
            message: 'Required input "url" is not bound',
            level: 'error',
            code: 'missing_input',
          },
        ]}
      />,
    );
    expect(screen.getByText('Required input "url" is not bound')).toBeTruthy();
  });

  it('leaves the other For Each settings to the generic fields', () => {
    const spy = vi.fn();
    render(<Harness initial={{ body, concurrency: 2 }} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Concurrency'), { target: { value: '5' } });
    expect(last(spy)).toEqual({ body, concurrency: 5 });
  });

  it('shows the server issues of the body step under its settings', () => {
    render(
      <Harness
        initial={{ body }}
        spy={() => {}}
        issues={[
          {
            path: 'nodes.0.config.body.config.timeoutMs',
            message: 'Expected a positive number',
            level: 'error',
            code: 'invalid_config',
          },
        ]}
      />,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/Expected a positive number/);
  });

  it('lists each version of a step once, so the choice is unambiguous', () => {
    const v2 = { ...capabilities[1]!, version: 2, key: 'core.parse_json@2' };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ConfigForm
        schema={forEachSchema}
        capabilityType="core.for_each"
        config={{ body }}
        capabilities={[...capabilities, v2]}
        issues={[]}
        onChange={() => {}}
      />,
    );
    const options = [...(screen.getByLabelText('Step') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(['core.http_request@1', 'core.parse_json@1', 'core.parse_json@2']);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
