import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { defineCapability } from '@aptamind/workflow-sdk';
import { CapabilityRegistry, forEachCapability } from '@aptamind/workflows';
import { validateCanvasSpec, type CanvasIssue } from './canvas-lint';

// Small stand-ins that mirror the shapes of the real core capabilities (the admin app does not
// depend on @aptamind/workflow-nodes); the real registry is exercised by canvas-workflows.int.test.ts.
const pure = { retryable: true, idempotency: 'pure', sideEffects: false } as const;
const cap = <I, O, C>(type: string, c: { input: z.ZodType<I>; output: z.ZodType<O>; config: z.ZodType<C> }) =>
  defineCapability({
    type,
    version: 1,
    title: type,
    description: type,
    category: 'transform',
    inputSchema: c.input,
    outputSchema: c.output,
    configSchema: c.config,
    execution: pure,
    async execute() {
      throw new Error('not executed in lint tests');
    },
  } as never);

const registry = new CapabilityRegistry().registerAll([
  cap('core.manual_trigger', {
    input: z.object({}),
    output: z.object({ payload: z.record(z.string(), z.unknown()).default({}) }),
    config: z.object({}),
  }),
  cap('core.http_request', {
    input: z.object({ url: z.string().url(), headers: z.record(z.string(), z.string()).optional() }),
    output: z.object({
      url: z.string(),
      status: z.number(),
      artifact: z.object({ key: z.string() }).optional(),
      text: z.string().optional(),
    }),
    config: z.object({
      method: z.enum(['GET', 'HEAD']).default('GET'),
      inlineTextMaxBytes: z.number().default(0),
      scope: z.object({ allowedHosts: z.array(z.string()).min(1) }).optional(),
    }),
  }),
  cap('core.parse_csv', {
    input: z.object({ artifact: z.object({ key: z.string() }).optional(), text: z.string().optional() }),
    output: z.object({ rows: z.array(z.record(z.string(), z.unknown())), count: z.number() }),
    config: z.object({ delimiter: z.string().default(',') }),
  }),
  cap('core.map_fields', {
    input: z.object({ records: z.array(z.record(z.string(), z.unknown())) }),
    output: z.object({ records: z.array(z.record(z.string(), z.unknown())) }),
    config: z.object({ mapping: z.record(z.string(), z.string()).default({}) }),
  }),
  cap('core.if', {
    input: z.object({ value: z.unknown().optional() }),
    output: z.object({ branch: z.enum(['true', 'false']), value: z.unknown().optional() }),
    config: z.object({ conditions: z.array(z.unknown()).default([]) }),
  }),
  cap('core.switch', {
    input: z.object({ value: z.unknown().optional() }),
    output: z.object({ branch: z.string(), value: z.unknown().optional() }),
    config: z.object({
      cases: z.array(z.object({ branch: z.string() })).default([]),
      defaultBranch: z.string().default('default'),
    }),
  }),
  forEachCapability as never,
]);

type N = {
  id: string;
  capability: { type: string; version: number };
  config?: Record<string, unknown>;
  input?: unknown;
};
const n = (id: string, type: string, extra: Partial<N> = {}): N => ({
  id,
  capability: { type, version: 1 },
  config: {},
  ...extra,
});
const spec = (
  nodes: N[],
  edges: Array<{ from: string; to: string; when?: { branch: string } }> = [],
  rest = {},
) => ({
  key: 'canvas.lint.test',
  title: 'Lint test',
  nodes,
  edges,
  ...rest,
});
const lint = (s: unknown) => validateCanvasSpec(registry, s);
const find = (issues: CanvasIssue[], code: string) => issues.filter((i) => i.code === code);
const SCOPE = { scope: { allowedHosts: ['example.com'] } };
const ref = (path: string, extra: Record<string, unknown> = {}) => ({ $ref: path, ...extra });

const http = (extra: Partial<N> = {}) =>
  n('http', 'core.http_request', { config: SCOPE, input: { url: 'https://example.com/a.csv' }, ...extra });

describe('validateCanvasSpec', () => {
  it('accepts a wired graph with no errors', () => {
    const res = lint(
      spec(
        [
          n('trigger', 'core.manual_trigger'),
          http(),
          n('parse', 'core.parse_csv', { input: { artifact: ref('nodes.http.output.artifact') } }),
          n('map', 'core.map_fields', { input: { records: ref('nodes.parse.output.rows') } }),
        ],
        [
          { from: 'trigger', to: 'http' },
          { from: 'http', to: 'parse' },
          { from: 'parse', to: 'map' },
        ],
      ),
    );
    expect(res.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('reports a malformed spec as invalid_spec', () => {
    const res = lint({ key: 'canvas.x.y', title: 'x' });
    expect(res.ok).toBe(false);
    expect(res.issues[0]).toMatchObject({ code: 'invalid_spec', level: 'error', path: 'nodes' });
    expect(res.spec).toBeUndefined();
  });

  it('flags an unknown capability with its node id', () => {
    const res = lint(spec([n('x', 'core.does_not_exist')]));
    expect(res.ok).toBe(false);
    expect(find(res.issues, 'unknown_capability')).toMatchObject([
      { nodeId: 'x', path: 'nodes.0.capability' },
    ]);
  });

  it('flags invalid config with node id and path', () => {
    const res = lint(spec([http({ config: { ...SCOPE, method: 'POST' } })]));
    expect(res.ok).toBe(false);
    expect(find(res.issues, 'invalid_config')).toMatchObject([
      { nodeId: 'http', path: 'nodes.0.config.method', level: 'error' },
    ]);
  });

  it('warns about config keys the capability will strip, without failing', () => {
    const res = lint(
      spec([http({ config: { ...SCOPE, sourceType: 'http', endpoint: 'https://example.com' } })]),
    );
    expect(res.ok).toBe(true);
    expect(find(res.issues, 'unknown_config_key').map((i) => [i.level, i.path, i.nodeId])).toEqual([
      ['warn', 'nodes.0.config.sourceType', 'http'],
      ['warn', 'nodes.0.config.endpoint', 'http'],
    ]);
  });

  it('requires bound inputs and warns on unknown input keys', () => {
    const missing = lint(spec([http({ input: {} })]));
    expect(find(missing.issues, 'missing_input')).toMatchObject([
      { nodeId: 'http', path: 'nodes.0.input.url', level: 'error' },
    ]);
    const absent = lint(spec([n('m', 'core.map_fields')]));
    expect(find(absent.issues, 'missing_input')).toMatchObject([
      { nodeId: 'm', path: 'nodes.0.input.records' },
    ]);
    const extra = lint(spec([http({ input: { url: 'https://example.com', bogus: 1 } })]));
    expect(extra.ok).toBe(true);
    expect(find(extra.issues, 'unknown_input_key')).toMatchObject([
      { level: 'warn', path: 'nodes.0.input.bogus' },
    ]);
  });

  it('binds a whole input to a ref without checking its keys', () => {
    const res = lint(
      spec(
        [n('t', 'core.manual_trigger'), n('m', 'core.map_fields', { input: ref('nodes.t.output.payload') })],
        [{ from: 't', to: 'm' }],
      ),
    );
    expect(find(res.issues, 'missing_input')).toEqual([]);
  });

  describe('$ref checks', () => {
    const wired = (input: unknown, edges = [{ from: 'http', to: 'parse' }]) =>
      lint(spec([http(), n('parse', 'core.parse_csv', { input })], edges));

    it('errors on an output path that does not exist', () => {
      const res = wired({ text: ref('nodes.http.output.body') });
      expect(res.ok).toBe(false);
      expect(find(res.issues, 'bad_output_path')).toMatchObject([
        { nodeId: 'parse', path: 'nodes.1.input.text.$ref' },
      ]);
    });

    it('warns on an optional output path unless the ref has a default', () => {
      const warned = wired({ text: ref('nodes.http.output.text') });
      expect(warned.ok).toBe(true);
      expect(find(warned.issues, 'optional_output_path')).toMatchObject([{ level: 'warn', nodeId: 'parse' }]);
      const quiet = wired({ text: ref('nodes.http.output.text', { default: '' }) });
      expect(find(quiet.issues, 'optional_output_path')).toEqual([]);
    });

    it('accepts any path below a record output', () => {
      const res = lint(
        spec(
          [
            n('t', 'core.manual_trigger'),
            n('p', 'core.parse_csv', { input: { text: ref('nodes.t.output.payload.a.b') } }),
          ],
          [{ from: 't', to: 'p' }],
        ),
      );
      expect(find(res.issues, 'bad_output_path')).toEqual([]);
      expect(find(res.issues, 'optional_output_path')).toEqual([]);
    });

    it('errors when the referenced node is not upstream or does not exist', () => {
      const notUpstream = wired({ text: ref('nodes.http.output.text', { default: '' }) }, []);
      expect(notUpstream.ok).toBe(false);
      expect(find(notUpstream.issues, 'not_upstream')).toMatchObject([{ nodeId: 'parse' }]);
      const unknown = wired({ text: ref('nodes.ghost.output.text') });
      expect(find(unknown.issues, 'unknown_node_ref')).toMatchObject([{ nodeId: 'parse' }]);
    });

    it('errors on a ref that is not nodes.<id>.output', () => {
      expect(find(wired({ text: ref('nodes.http.status') }).issues, 'bad_ref')).toHaveLength(1);
    });

    it('rejects item refs outside a for_each body and accepts them inside', () => {
      const outside = lint(
        spec(
          [http(), n('p', 'core.parse_csv', { input: { text: ref('item.text') } })],
          [{ from: 'http', to: 'p' }],
        ),
      );
      expect(find(outside.issues, 'item_outside_for_each')).toMatchObject([{ nodeId: 'p' }]);

      const inside = lint(
        spec(
          [
            n('t', 'core.manual_trigger'),
            n('m', 'core.map_fields', { input: { records: ref('nodes.t.output.payload.rows') } }),
            n('each', 'core.for_each', {
              input: { items: ref('nodes.m.output.records') },
              config: {
                body: {
                  capability: { type: 'core.http_request', version: 1 },
                  config: SCOPE,
                  input: { url: ref('item.url') },
                },
              },
            }),
          ],
          [
            { from: 't', to: 'm' },
            { from: 'm', to: 'each' },
          ],
        ),
      );
      expect(find(inside.issues, 'item_outside_for_each')).toEqual([]);
      expect(inside.issues.filter((i) => i.level === 'error')).toEqual([]);
    });

    it('warns about a run.input property the inputSchema does not declare', () => {
      const res = lint(
        spec([http({ input: { url: ref('run.input.nope') } })], [], {
          inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
        }),
      );
      expect(find(res.issues, 'unknown_run_input')).toMatchObject([{ level: 'warn', nodeId: 'http' }]);
      const ok = lint(
        spec([http({ input: { url: ref('run.input.url') } })], [], {
          inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
        }),
      );
      expect(find(ok.issues, 'unknown_run_input')).toEqual([]);
    });
  });

  describe('core.for_each bodies', () => {
    const each = (body: Record<string, unknown>) =>
      lint(
        spec(
          [
            n('t', 'core.manual_trigger'),
            n('each', 'core.for_each', {
              input: { items: ref('nodes.t.output.payload.rows') },
              config: { body },
            }),
          ],
          [{ from: 't', to: 'each' }],
        ),
      );

    it('validates the body config, which the runtime does not check', () => {
      const res = each({
        capability: { type: 'core.http_request', version: 1 },
        config: { ...SCOPE, method: 'POST' },
      });
      expect(find(res.issues, 'invalid_config')).toMatchObject([
        { nodeId: 'each', path: 'nodes.1.config.body.config.method' },
      ]);
    });

    it('requires the body capability inputs to be bound', () => {
      const res = each({
        capability: { type: 'core.http_request', version: 1 },
        config: SCOPE,
        input: { headers: {} },
      });
      expect(find(res.issues, 'missing_input')).toMatchObject([
        { nodeId: 'each', path: 'nodes.1.config.body.input.url' },
      ]);
    });

    it('checks refs inside the body input', () => {
      const res = each({
        capability: { type: 'core.http_request', version: 1 },
        config: SCOPE,
        input: { url: ref('nodes.ghost.output.url') },
      });
      expect(find(res.issues, 'unknown_node_ref')).toMatchObject([{ nodeId: 'each' }]);
    });

    it('rejects a body capability that is not registered, at any nesting level', () => {
      for (const cap of [
        { type: 'toString', version: 1 },
        { type: 'core.http_request', version: 99 },
      ])
        expect(find(each({ capability: cap }).issues, 'unknown_capability')).toMatchObject([
          { nodeId: 'each', path: 'nodes.1.config.body.capability' },
        ]);
      const nested = each({
        capability: { type: 'core.for_each', version: 1 },
        config: { body: { capability: { type: 'constructor', version: 1 } } },
      });
      expect(find(nested.issues, 'unknown_capability')).toMatchObject([
        { path: 'nodes.1.config.body.config.body.capability' },
      ]);
    });

    it('leaves the default body input ({ $ref: item }) alone', () => {
      const res = each({ capability: { type: 'core.map_fields', version: 1 } });
      expect(find(res.issues, 'missing_input')).toEqual([]);
    });
  });

  describe('branches and outputs', () => {
    const branchy = (type: string, config: Record<string, unknown>, when?: { branch: string }) =>
      lint(
        spec(
          [
            n('t', 'core.manual_trigger'),
            n('b', type, { config, input: { value: ref('nodes.t.output.payload') } }),
            n('x', 'core.manual_trigger'),
          ],
          [
            { from: 't', to: 'b' },
            { from: 'b', to: 'x', ...(when ? { when } : {}) },
          ],
        ),
      );

    it('rejects `when` on an edge from a node that does not branch', () => {
      const res = lint(
        spec(
          [n('a', 'core.manual_trigger'), n('b', 'core.manual_trigger')],
          [{ from: 'a', to: 'b', when: { branch: 'true' } }],
        ),
      );
      expect(res.ok).toBe(false);
      expect(find(res.issues, 'when_on_non_branch')).toMatchObject([{ nodeId: 'a', path: 'edges.0.when' }]);
    });

    it('rejects a branch value the node cannot emit', () => {
      expect(find(branchy('core.if', {}, { branch: 'maybe' }).issues, 'unknown_branch')).toHaveLength(1);
      expect(find(branchy('core.if', {}, { branch: 'true' }).issues, 'unknown_branch')).toEqual([]);
      const sw = { cases: [{ branch: 'big' }], defaultBranch: 'rest' };
      expect(find(branchy('core.switch', sw, { branch: 'huge' }).issues, 'unknown_branch')).toHaveLength(1);
      expect(find(branchy('core.switch', sw, { branch: 'big' }).issues, 'unknown_branch')).toEqual([]);
      expect(find(branchy('core.switch', sw, { branch: 'rest' }).issues, 'unknown_branch')).toEqual([]);
      expect(
        find(branchy('core.switch', { cases: [] }, { branch: 'default' }).issues, 'unknown_branch'),
      ).toEqual([]);
    });

    it('warns when a branching node has an edge without `when`', () => {
      expect(find(branchy('core.if', {}).issues, 'branch_without_when')).toMatchObject([
        { level: 'warn', nodeId: 'b' },
      ]);
    });

    it('warns about several end nodes unless outputNode is set', () => {
      const nodes = [
        n('t', 'core.manual_trigger'),
        n('a', 'core.manual_trigger'),
        n('b', 'core.manual_trigger'),
      ];
      const edges = [
        { from: 't', to: 'a' },
        { from: 't', to: 'b' },
      ];
      expect(find(lint(spec(nodes, edges)).issues, 'ambiguous_output')).toMatchObject([{ level: 'warn' }]);
      expect(find(lint(spec(nodes, edges, { outputNode: 'a' })).issues, 'ambiguous_output')).toEqual([]);
      expect(find(lint(spec(nodes.slice(0, 2), edges.slice(0, 1))).issues, 'ambiguous_output')).toEqual([]);
    });
  });

  describe('policy and graph', () => {
    it('reports a private-domain capability even when it is not registered', () => {
      const res = lint(spec([n('x', 'professional.load_snapshot')]));
      expect(res.ok).toBe(false);
      expect(find(res.issues, 'capability_not_allowed')).toMatchObject([{ nodeId: 'x' }]);
      expect(find(res.issues, 'unknown_capability')).toHaveLength(1);
    });

    it('rejects a non-canvas key and a disallowed registered capability', () => {
      const bad = lint({ ...spec([http()]), key: 'my.flow' });
      expect(find(bad.issues, 'key_prefix')).toHaveLength(1);
      expect(bad.ok).toBe(false);
      const denied = new CapabilityRegistry().registerAll([
        cap('market.resolve_company', { input: z.object({}), output: z.object({}), config: z.object({}) }),
      ]);
      const res = validateCanvasSpec(denied, spec([n('r', 'market.resolve_company')]));
      expect(find(res.issues, 'capability_not_allowed')).toMatchObject([{ nodeId: 'r', level: 'error' }]);
    });

    it('maps runtime graph errors (cycle, unknown edge endpoint) to invalid_graph', () => {
      const cycle = lint(
        spec(
          [n('a', 'core.manual_trigger'), n('b', 'core.manual_trigger')],
          [
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
          ],
        ),
      );
      expect(cycle.ok).toBe(false);
      expect(find(cycle.issues, 'invalid_graph')[0]?.message).toContain('cycle');
      const dangling = lint(spec([n('a', 'core.manual_trigger')], [{ from: 'a', to: 'zzz' }]));
      expect(find(dangling.issues, 'invalid_graph')[0]?.message).toContain('unknown node "zzz"');
    });

    it('does not duplicate node config errors reported by the runtime check', () => {
      const res = lint(spec([http({ config: { ...SCOPE, method: 'POST' } })]));
      expect(res.issues.filter((i) => i.path.endsWith('config.method'))).toHaveLength(1);
    });
  });

  it('rejects a spec with too many nodes before walking it', () => {
    const nodes = Array.from({ length: 501 }, (_, i) => n(`n${i}`, 'core.manual_trigger'));
    const res = lint(spec(nodes));
    expect(res.ok).toBe(false);
    expect(res.issues).toMatchObject([{ code: 'too_many_nodes', level: 'error' }]);
  });

  it('rejects defaultSchedule', () => {
    const res = lint(spec([n('t', 'core.manual_trigger')], [], { defaultSchedule: { intervalMinutes: 5 } }));
    expect(find(res.issues, 'schedule_not_allowed')).toHaveLength(1);
  });
});
