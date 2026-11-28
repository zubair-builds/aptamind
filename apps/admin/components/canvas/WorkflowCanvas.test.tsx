// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PALETTE_TYPES } from '@/lib/canvas/palette';
import type { CanvasCapability, JsonSchema } from '@/lib/canvas/types';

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
      nodes: Array<{ id: string; type?: string; data: { label: string; runState?: string } }>;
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
            <div key={n.id} data-node={n.id} data-type={n.type} data-run-state={n.data.runState}>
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
  io: { inputSchema?: JsonSchema; outputSchema?: JsonSchema } = {},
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
        required: ['records', 'count'],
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
let runResponse: () => Response;
let runDetail: () => Response;
let validateIssues: unknown[];

beforeEach(() => {
  calls = [];
  validateIssues = [];
  registerResponse = () =>
    new Response(JSON.stringify({ key: 'canvas.x', version: 1, created: true }), { status: 201 });
  runResponse = () => new Response(JSON.stringify({ runId: 'run_1', state: 'PENDING' }), { status: 202 });
  runDetail = () =>
    new Response(
      JSON.stringify({
        run: { state: 'COMPLETED', failedNodeIds: [] },
        nodes: [
          { nodeId: 'start', nodeRun: { state: 'COMPLETED' } },
          { nodeId: 'parse_csv_1', nodeRun: { state: 'COMPLETED' } },
        ],
      }),
      { status: 200 },
    );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
      if (url === '/api/canvas/capabilities')
        return new Response(JSON.stringify({ enabled: true, items: CAPS }), { status: 200 });
      if (url === '/api/workflows/validate')
        return new Response(JSON.stringify({ ok: validateIssues.length === 0, issues: validateIssues }), {
          status: 200,
        });
      if (url === '/api/workflows') return registerResponse();
      if (url === '/api/workflows/canvas.x/runs') return runResponse();
      if (url === '/api/runs/run_1') return runDetail();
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
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Workflow is invalid: nope');

    // Editing the workflow name changes the graph: the stale message goes away.
    fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'Another name' } });
    await waitFor(() => expect(screen.queryByText(/Workflow is invalid: nope/)).toBeNull());
  });

  it('clears a success banner when a step is added', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Map Fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Saved as canvas\.x/);
    fireEvent.click(screen.getByRole('button', { name: 'Add step: Parse CSV' }));
    await waitFor(() => expect(screen.queryByText(/Saved as canvas\.x/)).toBeNull());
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

const validateBodies = () =>
  calls
    .filter((c) => c.url === '/api/workflows/validate')
    .map(
      (c) =>
        JSON.parse(c.body ?? '{}') as {
          nodes: Array<{ id: string; input: Record<string, unknown> }>;
          edges: Array<Record<string, unknown>>;
          inputSchema?: unknown;
        },
    );

const addStep = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Add step: ${name}` }));
const selectNode = (id: string, others: string[]) =>
  act(() => {
    flow.changeNodes?.([
      ...others.map((o) => ({ type: 'select', id: o, selected: false })),
      { type: 'select', id, selected: true },
    ]);
  });

describe('WorkflowCanvas Start node and bindings', () => {
  it('adds the Start node with the first step, and sends it with its run input', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loaded();
    expect(document.querySelector('[data-node="start"]')).toBeNull();
    addStep('Parse CSV');
    expect(document.querySelector('[data-node="start"]')?.getAttribute('data-type')).toBe('start');
    expect(document.querySelectorAll('[data-node]').length).toBe(2);

    selectNode('start', ['parse_csv_1']);
    const start = screen.getByRole('complementary', { name: 'Start settings' });
    fireEvent.click(within(start).getByRole('button', { name: 'Add input' }));
    fireEvent.change(within(start).getByLabelText('Name'), { target: { value: 'csv' } });
    fireEvent.click(within(start).getByLabelText('Required'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const body = validateBodies().at(-1)!;
    expect(body.nodes[0]).toMatchObject({ id: 'start', input: { payload: { $ref: 'run.input' } } });
    expect(body.inputSchema).toEqual({
      type: 'object',
      properties: { csv: { type: 'string' } },
      required: ['csv'],
    });
    expect(body.edges).toContainEqual({ from: 'start', to: 'parse_csv_1' });
  });

  it('offers run input as a source to every step, bound with a $ref', async () => {
    await loaded();
    addStep('Parse CSV');
    selectNode('start', ['parse_csv_1']);
    const start = screen.getByRole('complementary', { name: 'Start settings' });
    fireEvent.click(within(start).getByRole('button', { name: 'Add input' }));
    fireEvent.change(within(start).getByLabelText('Name'), { target: { value: 'csv' } });
    selectNode('parse_csv_1', ['start']);
    const select = screen.getByLabelText('Text source') as HTMLSelectElement;
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Run input']);
    fireEvent.change(select, { target: { value: 'ref:run.input.csv' } });
    expect(
      within(screen.getByRole('complementary', { name: 'Step settings' })).getByText('run.input.csv'),
    ).toBeTruthy();
  });

  it('wires a connection from what is upstream and offers only upstream steps as sources', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loaded();
    addStep('Parse CSV');
    addStep('Map Fields');
    // Before the connection: nothing upstream of Map Fields.
    let select = screen.getByLabelText('Records source') as HTMLSelectElement;
    expect(select.value).toBe('unbound');
    expect(select.querySelectorAll('optgroup')).toHaveLength(0);

    act(() => flow.connect?.({ source: 'parse_csv_1', target: 'map_fields_2' }));
    select = screen.getByLabelText('Records source') as HTMLSelectElement;
    expect(select.value).toBe('ref:nodes.parse_csv_1.output.records');
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Parse CSV']);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const map = validateBodies()
      .at(-1)!
      .nodes.find((n) => n.id === 'map_fields_2');
    expect(map?.input).toEqual({ records: { $ref: 'nodes.parse_csv_1.output.records' } });

    // The upstream step cannot read from a step after it.
    selectNode('parse_csv_1', ['map_fields_2', 'start']);
    const parseSource = screen.getByLabelText('Text source') as HTMLSelectElement;
    expect(parseSource.querySelectorAll('optgroup')).toHaveLength(0);
  });

  it('drops a binding to a step that no longer leads into the step when the connection is removed', async () => {
    await loaded();
    addStep('Parse CSV');
    addStep('Map Fields');
    act(() => flow.connect?.({ source: 'parse_csv_1', target: 'map_fields_2' }));
    expect((screen.getByLabelText('Records source') as HTMLSelectElement).value).toBe(
      'ref:nodes.parse_csv_1.output.records',
    );
    const edge = flow.edges.find((e) => e.source === 'parse_csv_1');
    act(() => flow.changeEdges?.([{ type: 'remove', id: edge!.id }]));
    expect((screen.getByLabelText('Records source') as HTMLSelectElement).value).toBe('unbound');
  });

  it('gives each connection from an If its own branch and lets the user change it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loaded();
    addStep('If');
    addStep('Parse CSV');
    addStep('Map Fields');
    act(() => flow.connect?.({ source: 'if_1', target: 'parse_csv_2' }));
    act(() => flow.connect?.({ source: 'if_1', target: 'map_fields_3' }));
    const own = flow.edges.filter((e) => e.source === 'if_1');
    expect(own.map((e) => e.data?.branch)).toEqual(['true', 'false']);

    selectNode('if_1', ['start', 'parse_csv_2', 'map_fields_3']);
    act(() => {
      flow.changeNodes?.([{ type: 'select', id: 'if_1', selected: false }]);
      flow.changeEdges?.([{ type: 'select', id: own[1]!.id, selected: true }]);
    });
    const panel = screen.getByRole('complementary', { name: 'Connection settings' });
    const branch = within(panel).getByLabelText('Follow when the branch is') as HTMLSelectElement;
    expect(branch.value).toBe('false');
    fireEvent.change(branch, { target: { value: 'true' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const edges = validateBodies().at(-1)!.edges;
    expect(edges).toContainEqual({ from: 'if_1', to: 'map_fields_3', when: { branch: 'true' } });
  });
});

describe('WorkflowCanvas review fixes', () => {
  it("hides a step's issues from the last check as soon as the graph changes, until the new check arrives", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer = true;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
        if (url === '/api/canvas/capabilities')
          return new Response(JSON.stringify({ enabled: true, items: CAPS }), { status: 200 });
        if (!answer) return new Promise<Response>(() => undefined); // the next check is still running
        return new Response(
          JSON.stringify({
            ok: false,
            issues: [
              {
                nodeId: 'map_fields_1',
                path: 'nodes.1.config.mapping',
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
    addStep('Map Fields');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const panel = screen.getByRole('complementary', { name: 'Step settings' });
    expect(await within(panel).findByText('Mapping is empty')).toBeTruthy();
    expect(screen.getByText('1 error to fix')).toBeTruthy();

    answer = false;
    fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'Edited name' } });
    expect(within(panel).queryByText('Mapping is empty')).toBeNull();
    expect(screen.queryByText('1 error to fix')).toBeNull();
    expect(screen.getByText('Checking…')).toBeTruthy();
  });

  it('refuses to save or export while a field holds JSON it could not use, and sends nothing', async () => {
    await loaded();
    addStep('Parse CSV');
    const raw = screen.getByLabelText('Input (JSON)') as HTMLTextAreaElement;
    fireEvent.change(raw, { target: { value: '{"text":' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);
    // Saving is off, and says why; nothing is sent.
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Save & Run' }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById('save-block-reason')?.textContent).toMatch(/not valid before saving/);
    expect(calls.some((c) => c.url === '/api/workflows' && c.method === 'POST')).toBe(false);

    // Export is refused the same way: no file is made.
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: () => undefined }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export spec' }));
    expect(createUrl).not.toHaveBeenCalled();

    // Back to valid JSON: saving goes through.
    fireEvent.change(raw, { target: { value: '{"text":"a,b"}' } });
    await waitFor(() => expect(screen.queryByText(/Not valid JSON/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Saved as canvas\.x/);
    expect(calls.some((c) => c.url === '/api/workflows' && c.method === 'POST')).toBe(true);
  });

  it('asks before switching from one template to another, every time', async () => {
    await loaded();
    const first = 'HTTP + CSV → Map fields';
    const second = 'CSV → For each row';
    fireEvent.click(screen.getByRole('button', { name: first }));
    expect(screen.queryByRole('button', { name: 'Replace with template' })).toBeNull(); // empty canvas: no question
    const names = () =>
      [...document.querySelectorAll('[data-node]')].map((n) => n.getAttribute('data-node')).join(',');
    const before = names();

    fireEvent.click(screen.getByRole('button', { name: second }));
    expect(await screen.findByText('Replace the current canvas?')).toBeTruthy();
    expect(names()).toBe(before);

    fireEvent.click(screen.getByRole('button', { name: 'Keep my canvas' }));
    await waitFor(() => expect(screen.queryByText('Replace the current canvas?')).toBeNull());
    expect(names()).toBe(before);

    fireEvent.click(screen.getByRole('button', { name: second }));
    expect(await screen.findByText('Replace the current canvas?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace with template' }));
    await waitFor(() => expect(screen.queryByText('Replace the current canvas?')).toBeNull());
    expect(names()).not.toBe(before);

    fireEvent.click(screen.getByRole('button', { name: first }));
    expect(await screen.findByText('Replace the current canvas?')).toBeTruthy();
  });

  it('counts only steps, not the Start node, when deciding whether the canvas is empty', async () => {
    await loaded();
    addStep('Parse CSV');
    const edge = document.querySelector('[data-node="parse_csv_1"]');
    expect(edge).toBeTruthy();
    // Removing the only step leaves just Start behind: the canvas counts as empty again, no question.
    act(() => flow.changeNodes?.([{ type: 'remove', id: 'parse_csv_1' }]));
    fireEvent.click(screen.getByRole('button', { name: 'HTTP + CSV → Map fields' }));
    expect(screen.queryByText('Replace the current canvas?')).toBeNull();
    expect(document.querySelectorAll('[data-node]').length).toBe(4);
  });
});

const posts = (url: string) => calls.filter((c) => c.url === url && c.method === 'POST');
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('WorkflowCanvas Save & Run', () => {
  it('saves, starts a run, links to it and shows each step state on the nodes', async () => {
    await loaded();
    addStep('Parse CSV');
    click('Save & Run');
    await screen.findByText(/Saved as canvas\.x \(version 1\)\. Run started\./);

    expect(posts('/api/workflows')).toHaveLength(1);
    const run = posts('/api/workflows/canvas.x/runs');
    expect(run).toHaveLength(1);
    expect(JSON.parse(run[0]!.body ?? '{}')).toEqual({ input: {}, version: 1 });

    const panel = screen.getByRole('region', { name: 'Run' });
    expect(
      (
        (await within(panel).findByRole('link', { name: 'Open run in Runs' })) as HTMLAnchorElement
      ).getAttribute('href'),
    ).toBe('/runs/run_1');
    expect(
      (within(panel).getByRole('link', { name: 'View workflow' }) as HTMLAnchorElement).getAttribute('href'),
    ).toBe('/workflows/canvas.x');
    await waitFor(() =>
      expect(document.querySelector('[data-node="parse_csv_1"]')?.getAttribute('data-run-state')).toBe(
        'COMPLETED',
      ),
    );
    expect(document.querySelector('[data-node="start"]')?.getAttribute('data-run-state')).toBe('COMPLETED');
  });

  it('hides the step states once the graph changes, and runs a graph that is already saved without saving it again', async () => {
    await loaded();
    addStep('Parse CSV');
    click('Save & Run');
    await waitFor(() =>
      expect(document.querySelector('[data-node="parse_csv_1"]')?.getAttribute('data-run-state')).toBe(
        'COMPLETED',
      ),
    );

    // The same graph: the button says Run and only starts a run.
    click('Run');
    await waitFor(() => expect(posts('/api/workflows/canvas.x/runs')).toHaveLength(2));
    expect(posts('/api/workflows')).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'Another name' } });
    await waitFor(() =>
      expect(document.querySelector('[data-node="parse_csv_1"]')?.getAttribute('data-run-state')).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Save & Run' })).toBeTruthy();
  });

  it('asks for the run input first: nothing is saved until a required value is filled in, then it is sent typed', async () => {
    await loaded();
    addStep('Parse CSV');
    selectNode('start', ['parse_csv_1']);
    const start = screen.getByRole('complementary', { name: 'Start settings' });
    fireEvent.click(within(start).getByRole('button', { name: 'Add input' }));
    fireEvent.change(within(start).getByLabelText('Name'), { target: { value: 'limit' } });
    fireEvent.change(within(start).getByLabelText('Type'), { target: { value: 'integer' } });
    fireEvent.click(within(start).getByLabelText('Required'));

    click('Save & Run');
    expect(await screen.findByText('This is required.')).toBeTruthy();
    expect(posts('/api/workflows')).toHaveLength(0);

    const panel = screen.getByRole('region', { name: 'Run' });
    fireEvent.change(within(panel).getByLabelText(/limit/), { target: { value: '2.5' } });
    expect(screen.queryByText('This is required.')).toBeNull();
    click('Save & Run');
    expect(await screen.findByText('Enter a whole number.')).toBeTruthy();
    expect(posts('/api/workflows')).toHaveLength(0);

    fireEvent.change(within(panel).getByLabelText(/limit/), { target: { value: '7' } });
    click('Save & Run');
    await screen.findByText(/Run started\./);
    expect(JSON.parse(posts('/api/workflows/canvas.x/runs')[0]!.body ?? '{}')).toEqual({
      input: { limit: 7 },
      version: 1,
    });
  });

  it('maps a refused save onto the steps and starts no run', async () => {
    const issues = [
      {
        nodeId: 'map_fields_1',
        path: 'nodes.1.config.mapping',
        message: 'Mapping is empty',
        level: 'error',
        code: 'invalid_config',
      },
    ];
    // Once the server has refused it, its own check says the same.
    registerResponse = () => {
      validateIssues = issues;
      return new Response(
        JSON.stringify({
          error: {
            code: 'validation_error',
            message: 'Workflow is invalid: Mapping is empty',
            issues,
          },
        }),
        { status: 400 },
      );
    };
    await loaded();
    addStep('Map Fields');
    click('Save & Run');
    expect(await screen.findByText(/Workflow is invalid/)).toBeTruthy();
    expect(posts('/api/workflows/canvas.x/runs')).toHaveLength(0);
    const panel = screen.getByRole('complementary', { name: 'Step settings' });
    expect(await within(panel).findByText('Mapping is empty')).toBeTruthy();
    // Now the graph is known to be wrong: saving is off and says why.
    expect((screen.getByRole('button', { name: 'Save & Run' }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById('save-block-reason')?.textContent).toMatch(/Fix the error/);
  });

  it('says so when the run does not start, after the save went through', async () => {
    runResponse = () =>
      new Response(JSON.stringify({ error: { code: 'bad_request', message: 'Run input is invalid' } }), {
        status: 400,
      });
    await loaded();
    addStep('Parse CSV');
    click('Save & Run');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Saved as canvas\.x, but the run did not start: Run input is invalid/,
    );
    // The graph is saved: the next click only retries the run.
    click('Run');
    await waitFor(() => expect(posts('/api/workflows/canvas.x/runs')).toHaveLength(2));
    expect(posts('/api/workflows')).toHaveLength(1);
  });

  it('only saves with Save, and offers nothing to save on an empty canvas', async () => {
    await loaded();
    expect(screen.queryByRole('region', { name: 'Run' })).toBeNull();
    addStep('Parse CSV');
    click('Save');
    await screen.findByText(/Saved as canvas\.x \(version 1\)\./);
    expect(posts('/api/workflows/canvas.x/runs')).toHaveLength(0);
    click('Save');
    await screen.findByText(/Already saved as canvas\.x/);
    expect(posts('/api/workflows')).toHaveLength(1);
  });
});

describe('WorkflowCanvas template replace prompt', () => {
  const T1 = 'HTTP + CSV → Map fields';
  const T2 = 'CSV → For each row';

  it('always asks when the canvas holds a step the user added, whichever template is chosen', async () => {
    await loaded();
    addStep('Parse CSV');
    for (const name of [T1, T2]) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(await screen.findByText('Replace the current canvas?')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Keep my canvas' }));
      await waitFor(() => expect(screen.queryByText('Replace the current canvas?')).toBeNull());
      expect(document.querySelector('[data-node="parse_csv_1"]')).toBeTruthy(); // never replaced unasked
    }
  });

  it('does not ask on the default canvas (nothing but Start), as on a fresh load', async () => {
    await loaded();
    // A fresh load holds nothing.
    fireEvent.click(screen.getByRole('button', { name: T1 }));
    expect(screen.queryByText('Replace the current canvas?')).toBeNull();
    expect(document.querySelector('[data-node="start"]')).toBeTruthy();
  });

  it('asks again for a template that was loaded and then changed by the user', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: T1 }));
    addStep('Parse CSV');
    fireEvent.click(screen.getByRole('button', { name: T2 }));
    expect(await screen.findByText('Replace the current canvas?')).toBeTruthy();
  });
});
