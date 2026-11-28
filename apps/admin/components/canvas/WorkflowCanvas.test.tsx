// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PALETTE_TYPES } from '@/lib/canvas/palette';
import type { CanvasCapability } from '@/lib/canvas/types';

// React Flow needs layout APIs happy-dom lacks; the graph state hooks are what the canvas uses.
// What a test needs of the graph: the callbacks the canvas gave React Flow (connect, select).
const flow: {
  connect?: (c: { source: string; target: string }) => void;
  changeEdges?: (changes: unknown[]) => void;
  changeNodes?: (changes: unknown[]) => void;
  edges: Array<{ id: string; source: string; target: string; data?: { branch?: string } }>;
} = { edges: [] };

vi.mock('@xyflow/react', () => {
  type Change = { type: string; id: string; selected?: boolean };
  const useGraphState = (initial: unknown[]) => {
    const [v, set] = useState(initial as Array<{ id: string }>);
    const onChange = (changes: Change[]) =>
      set((cur) =>
        cur.flatMap((x) => {
          const mine = changes.filter((c) => c.id === x.id);
          if (mine.some((c) => c.type === 'remove')) return [];
          const sel = mine.find((c) => c.type === 'select');
          return [sel ? { ...x, selected: sel.selected } : x];
        }),
      );
    return [v, set, onChange] as const;
  };
  return {
    ReactFlow: ({
      nodes,
      edges,
      onConnect,
      onEdgesChange,
      onNodesChange,
      children,
    }: {
      nodes: Array<{ id: string; type?: string; data: { label: string } }>;
      edges: typeof flow.edges;
      onConnect: typeof flow.connect;
      onEdgesChange: typeof flow.changeEdges;
      onNodesChange: typeof flow.changeNodes;
      children?: ReactNode;
    }) => {
      flow.connect = onConnect;
      flow.changeEdges = onEdgesChange;
      flow.changeNodes = onNodesChange;
      flow.edges = edges;
      return (
        <div data-testid="flow">
          {nodes.map((n) => (
            <div key={n.id} data-node={n.id} data-type={n.type}>
              {n.data.label}
            </div>
          ))}
          {children}
        </div>
      );
    },
    Background: () => null,
    MiniMap: () => null,
    Controls: () => null,
    Handle: () => null,
    BackgroundVariant: { Dots: 'dots' },
    Position: { Left: 'left', Right: 'right' },
    addEdge: (c: { source: string; target: string }, eds: unknown[]) => [
      ...eds,
      { id: `${c.source}->${c.target}`, ...c },
    ],
    useNodesState: useGraphState,
    useEdgesState: useGraphState,
  };
});
vi.mock('@xyflow/react/dist/style.css', () => ({}));

import WorkflowCanvas from './WorkflowCanvas';

const cap = (
  type: string,
  title: string,
  stage: CanvasCapability['stage'],
  configSchema = {},
  io: { inputSchema?: object; outputSchema?: object } = {},
): CanvasCapability => ({
  type,
  version: 1,
  key: `${type}@1`,
  title,
  description: '',
  category: 'x',
  stage,
  tier: 'A',
  configSchema,
  inputSchema: {},
  outputSchema: {},
  ...io,
});

const CAPS = [
  cap('core.http_request', 'HTTP Request / Download', 'connect', {
    type: 'object',
    properties: {
      scope: { type: 'object', properties: { allowedHosts: { type: 'array', items: { type: 'string' } } } },
    },
  }),
  cap(
    'core.parse_csv',
    'Parse CSV',
    'understand',
    {},
    {
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      outputSchema: {
        type: 'object',
        properties: { records: { type: 'object' }, count: { type: 'number' } },
      },
    },
  ),
  cap(
    'core.map_fields',
    'Map Fields',
    'enrich',
    {
      type: 'object',
      properties: { mapping: { type: 'object', additionalProperties: { type: 'string' } } },
      required: ['mapping'],
    },
    {
      inputSchema: { type: 'object', properties: { records: { type: 'object' } }, required: ['records'] },
      outputSchema: { type: 'object', properties: { records: { type: 'object' } } },
    },
  ),
  cap('core.if', 'If', 'control', { type: 'object', properties: {} }),
  cap('core.for_each', 'For Each', 'control', {
    type: 'object',
    properties: { body: { type: 'object' } },
    required: ['body'],
  }),
  // Never offered by the server, but even if it were, the palette is curated.
  cap('core.mcp_call', 'MCP Source', 'connect'),
];

type Call = { url: string; method: string; body?: string };
let calls: Call[];
let registerResponse: () => Response;

beforeEach(() => {
  calls = [];
  registerResponse = () =>
    new Response(JSON.stringify({ key: 'canvas.x', version: 1, created: true }), { status: 201 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
      if (url === '/api/canvas/capabilities')
        return new Response(JSON.stringify({ enabled: true, items: CAPS }), { status: 200 });
      if (url === '/api/workflows/validate')
        return new Response(JSON.stringify({ ok: true, issues: [] }), { status: 200 });
      if (url === '/api/workflows') return registerResponse();
      return new Response('{}', { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function loaded() {
  render(<WorkflowCanvas />);
  await screen.findByRole('button', { name: 'Add step: Parse CSV' });
}

describe('WorkflowCanvas palette', () => {
  it('offers the curated server steps and no MCP Source', async () => {
    await loaded();
    expect(screen.queryByText(/MCP/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add step: Map Fields' })).toBeTruthy();
    expect(PALETTE_TYPES).not.toContain('core.mcp_call');
  });

  it('adds a step with real config (no source descriptor) and opens its inspector', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Map Fields' }));
    expect(screen.getByRole('complementary', { name: 'Step settings' })).toBeTruthy();
    expect(document.querySelector('[data-node="map_fields_1"]')).toBeTruthy();
  });
});

describe('WorkflowCanvas banner', () => {
  it('shows a failed registration and clears the banner as soon as the graph changes', async () => {
    registerResponse = () =>
      new Response(
        JSON.stringify({ error: { code: 'validation_error', message: 'Workflow is invalid: nope' } }),
        { status: 400 },
      );
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Map Fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Register workflow' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Workflow is invalid: nope');

    // Editing the workflow name changes the graph: the stale message goes away.
    fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'Another name' } });
    await waitFor(() => expect(screen.queryByText(/Workflow is invalid: nope/)).toBeNull());
  });

  it('clears a success banner when a step is added', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Map Fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Register workflow' }));
    await screen.findByText(/Registered as canvas\.x/);
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Parse CSV' }));
    await waitFor(() => expect(screen.queryByText(/Registered as canvas\.x/)).toBeNull());
  });
});

describe('WorkflowCanvas validation', () => {
  it('dry-runs the graph on the server and shows per-step issues from the structured response', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
        if (url === '/api/canvas/capabilities')
          return new Response(JSON.stringify({ enabled: true, items: CAPS }), { status: 200 });
        return new Response(
          JSON.stringify({
            ok: false,
            issues: [
              {
                nodeId: 'map_fields_1',
                path: 'nodes.0.config.mapping',
                message: 'Mapping is empty',
                level: 'error',
                code: 'invalid_config',
              },
            ],
          }),
          { status: 200 },
        );
      },
    );
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Map Fields' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const validateCall = calls.find((c) => c.url === '/api/workflows/validate');
    expect(validateCall?.method).toBe('POST');
    expect(JSON.parse(validateCall?.body ?? '{}')).toMatchObject({
      key: 'canvas.new.canvas.workflow',
      nodes: [
        { id: 'start', capability: { type: 'core.manual_trigger', version: 1 } },
        { id: 'map_fields_1', capability: { type: 'core.map_fields', version: 1 }, config: { mapping: {} } },
      ],
    });
    const panel = screen.getByRole('complementary', { name: 'Step settings' });
    expect(await within(panel).findByText('Mapping is empty')).toBeTruthy();
    expect(screen.getByText('1 error to fix')).toBeTruthy();
  });
});

describe('WorkflowCanvas validation failures', () => {
  it('says so when the server cannot check the graph instead of staying on "Checking…"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loaded();
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url) === '/api/workflows/validate'
        ? new Response('{}', { status: 500 })
        : new Response('{}', { status: 404 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Parse CSV' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByText("Couldn't check this workflow")).toBeTruthy();
    expect(screen.queryByText('Checking…')).toBeNull();
  });
});

describe('WorkflowCanvas templates', () => {
  it('loads a template onto an empty canvas without asking, keeping nothing of the old state', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'HTTP + CSV → Map fields' }));
    // Start and the three steps.
    expect(document.querySelectorAll('[data-node]').length).toBe(4);
    expect((screen.getByLabelText('Workflow name') as HTMLInputElement).value).toBe('HTTP CSV map');
  });

  it('asks before replacing a canvas that has content and keeps a title the user chose', async () => {
    await loaded();
    fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'My own title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Parse CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'HTTP + CSV → Map fields' }));
    expect(document.querySelectorAll('[data-node]').length).toBe(2); // Start and the step: not replaced yet
    fireEvent.click(await screen.findByRole('button', { name: 'Replace with template' }));
    expect(document.querySelectorAll('[data-node]').length).toBe(4);
    expect((screen.getByLabelText('Workflow name') as HTMLInputElement).value).toBe('My own title');
  });
});
