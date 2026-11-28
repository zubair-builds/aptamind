import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoWireNode } from '../canvas/bindings';
import { buildSpec, type CanvasNodeData } from '../canvas/model';
import { startNodeData } from '../canvas/templates';
import type { CanvasCapability, CanvasIssue } from '../canvas/types';
import { type ApiHarness, startApiHarness } from './market-test-harness';

/**
 * The canvas model end to end against the real registry and a real worker: Start (run input) → Parse
 * CSV → Map Fields → Filter, with the bindings the canvas writes (auto-wire from connections), registered,
 * run and checked. Offline: the CSV text is the run input, so nothing leaves the process.
 */

let h: ApiHarness;
let caps: CanvasCapability[];

beforeAll(async () => {
  h = await startApiHarness('canvas-e2e');
  caps = ((await h.get('/api/canvas/capabilities')).body as { items: CanvasCapability[] }).items;
});
afterAll(async () => {
  await h?.close();
});

const cap = (type: string) => caps.find((c) => c.type === type)!;
const step = (id: string, type: string, config: Record<string, unknown>, input: unknown = {}) => ({
  id,
  data: {
    label: id,
    stage: cap(type).stage,
    capabilityType: type,
    capabilityVersion: cap(type).version,
    config,
    input,
  } as CanvasNodeData,
});

/** Nodes as the canvas holds them after the user connected csv → map → filter (auto-wired). */
function canvasGraph(title: string) {
  let nodes = [
    {
      id: 'start',
      data: startNodeData(caps, [{ name: 'csv', type: 'string', required: true, description: 'CSV text' }]),
    },
    step('csv', 'core.parse_csv', {}, { text: { $ref: 'run.input.csv' } }),
    step('map', 'core.map_fields', {
      mapping: { name: 'Name', city: { path: 'City', transforms: ['trim'] } },
    }),
    step('keep', 'core.filter', { mode: 'all', conditions: [{ path: 'city', op: 'neq', value: 'Leeds' }] }),
  ];
  const edges = [
    { source: 'csv', target: 'map' },
    { source: 'map', target: 'keep' },
  ];
  for (const e of edges) nodes = autoWireNode(e.target, nodes, edges, caps);
  return { nodes, edges, spec: buildSpec(title, nodes, edges) };
}

describe('canvas end to end', () => {
  it('auto-wires the connections and emits Start, run input schema and bindings', () => {
    const { spec } = canvasGraph('E2E wiring');
    expect(spec.inputSchema).toEqual({
      type: 'object',
      properties: { csv: { type: 'string', description: 'CSV text' } },
      required: ['csv'],
    });
    const byId = Object.fromEntries(spec.nodes.map((n) => [n.id, n]));
    expect(byId.start?.capability.type).toBe('core.manual_trigger');
    expect(byId.start?.input).toEqual({ payload: { $ref: 'run.input' } });
    expect(byId.map?.input).toEqual({ records: { $ref: 'nodes.csv.output.records' } });
    expect(byId.keep?.input).toEqual({ records: { $ref: 'nodes.map.output.records' } });
    expect(spec.edges[0]).toEqual({ from: 'start', to: 'csv' });
  });

  it('validates, registers, runs to COMPLETED and returns the mapped rows', async () => {
    const { spec } = canvasGraph('E2E happy path');
    const validated = await h.post('/api/workflows/validate', spec);
    const body = validated.body as { ok: boolean; issues: CanvasIssue[] };
    expect(body.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(body.ok).toBe(true);

    const created = await h.post('/api/workflows', spec);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await h.post('/api/workflows', spec)).status).toBe(409);

    const csv = 'Name,City\nAcme,London \nBeta,Leeds\nCore,Bristol\n';
    const started = await h.post(`/api/workflows/${spec.key}/runs`, { input: { csv } });
    expect(started.status).toBe(202);
    const { runId } = started.body as { runId: string };
    await h.waitRun(runId);

    const detail = (await h.get(`/api/runs/${runId}`)).body as {
      run: {
        state: string;
        labels: Record<string, string>;
        output?: { count?: number; dropped?: number };
      };
      nodes: Array<{ nodeId: string; nodeRun?: { state: string } }>;
    };
    expect(detail.run.state).toBe('COMPLETED');
    expect(detail.run.labels.origin).toBe('canvas');
    expect(detail.nodes.map((n) => n.nodeId).sort()).toEqual(['csv', 'keep', 'map', 'start']);
    expect(detail.nodes.map((n) => n.nodeRun?.state)).toEqual(Array(4).fill('COMPLETED'));
    // Filter dropped the Leeds row; the other two reached the run output through the bindings.
    expect(detail.run.output).toMatchObject({ count: 2, dropped: 1 });

    const listed = (await h.get(`/api/runs?workflowKey=${spec.key}`)).body as {
      items: Array<{ _id: string }>;
    };
    expect(listed.items.map((r) => r._id)).toContain(runId);
  });

  it('flags an unbound required input and never registers an unreachable reference', async () => {
    const { nodes, edges } = canvasGraph('E2E unbound');
    const unbound = nodes.map((n) => (n.id === 'map' ? { ...n, data: { ...n.data, input: {} } } : n));
    const res = await h.post('/api/workflows/validate', buildSpec('E2E unbound', unbound, edges));
    const issues = (res.body as { issues: CanvasIssue[] }).issues;
    expect(issues.some((i) => i.level === 'error' && i.code === 'missing_input' && i.nodeId === 'map')).toBe(
      true,
    );

    // A reference to a step that is not upstream is an error too (what a stale binding would be).
    const notUpstream = nodes.map((n) =>
      n.id === 'map'
        ? { ...n, data: { ...n.data, input: { records: { $ref: 'nodes.keep.output.records' } } } }
        : n,
    );
    const bad = await h.post('/api/workflows', buildSpec('E2E not upstream', notUpstream, edges));
    expect(bad.status).toBe(400);
  });

  it('follows the branch of an If connection', async () => {
    const nodes = [
      { id: 'start', data: startNodeData(caps, [{ name: 'rec', type: 'object', required: true }]) },
      step(
        'gate',
        'core.if',
        { conditions: [{ path: 'tier', op: 'eq', value: 'paid' }] },
        { value: { $ref: 'run.input.rec' } },
      ),
      step('yes', 'core.parse_json', {}, { text: '[]' }),
      step('no', 'core.parse_json', {}, { text: '[]' }),
    ];
    const edges = [
      { source: 'gate', target: 'yes', data: { branch: 'true' } },
      { source: 'gate', target: 'no', data: { branch: 'false' } },
    ];
    const spec = buildSpec('E2E branches', nodes, edges);
    expect(spec.edges.filter((e) => e.from === 'gate')).toEqual([
      { from: 'gate', to: 'yes', when: { branch: 'true' } },
      { from: 'gate', to: 'no', when: { branch: 'false' } },
    ]);
    const res = await h.post('/api/workflows/validate', spec);
    const issues = (res.body as { issues: CanvasIssue[] }).issues;
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);

    // Run it: only the branch the If chose runs.
    expect((await h.post('/api/workflows', spec)).status).toBe(201);
    const started = await h.post(`/api/workflows/${spec.key}/runs`, { input: { rec: { tier: 'paid' } } });
    const { runId } = started.body as { runId: string };
    await h.waitRun(runId);
    const detail = (await h.get(`/api/runs/${runId}`)).body as {
      run: { state: string };
      nodes: Array<{ nodeId: string; nodeRun?: { state: string } }>;
    };
    const state = Object.fromEntries(detail.nodes.map((n) => [n.nodeId, n.nodeRun?.state]));
    expect(detail.run.state).toBe('COMPLETED');
    expect(state.yes).toBe('COMPLETED');
    expect(state.no).not.toBe('COMPLETED');
  });
});
