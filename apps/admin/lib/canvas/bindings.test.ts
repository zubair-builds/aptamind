import { describe, expect, it } from 'vitest';
import {
  ITEM_SOURCES,
  ancestorsOf,
  autoWireInput,
  autoWireNode,
  bindingOf,
  dropStaleRefs,
  inputFields,
  isRefTemplate,
  outputPaths,
  reconcileBindings,
  runInputSources,
  sourceText,
  stepSources,
  withBinding,
} from './bindings';
import type { CanvasNodeData } from './model';
import type { CanvasCapability, JsonSchema } from './types';

const cap = (type: string, inputSchema: JsonSchema, outputSchema: JsonSchema): CanvasCapability => ({
  type,
  version: 1,
  key: `${type}@1`,
  title: type,
  description: '',
  category: 'x',
  stage: 'connect',
  tier: 'A',
  configSchema: {},
  inputSchema,
  outputSchema,
});

const CAPS: CanvasCapability[] = [
  cap(
    'core.http_request',
    {
      type: 'object',
      properties: { url: { type: 'string' }, headers: { type: 'object' } },
      required: ['url'],
    },
    {
      type: 'object',
      properties: {
        status: { type: 'number' },
        url: { type: 'string' },
        artifact: { type: 'object', properties: { key: { type: 'string' }, size: { type: 'number' } } },
        text: { type: 'string' },
      },
      required: ['status', 'url'],
    },
  ),
  cap(
    'core.parse_csv',
    {
      anyOf: [
        { type: 'object', properties: { artifact: { type: 'object' } }, required: ['artifact'] },
        { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      ],
    },
    {
      type: 'object',
      properties: {
        records: { type: 'array', items: {} },
        columns: { type: 'array' },
        rowCount: { type: 'number' },
      },
      required: ['records', 'columns', 'rowCount'],
    },
  ),
  cap(
    'core.map_fields',
    { type: 'object', properties: { records: { type: 'array' } }, required: ['records'] },
    {
      type: 'object',
      properties: { records: { type: 'array' }, count: { type: 'number' } },
      required: ['records', 'count'],
    },
  ),
  cap(
    'core.for_each',
    { type: 'object', properties: { items: { type: 'array' } }, required: ['items'] },
    { type: 'object', properties: { outputs: { type: 'array' } }, required: ['outputs'] },
  ),
];

const node = (id: string, type: string, input?: unknown, label = id) => ({
  id,
  data: {
    label,
    stage: 'connect',
    capabilityType: type,
    capabilityVersion: 1,
    config: {},
    input,
  } as CanvasNodeData,
});
const edge = (source: string, target: string) => ({ source, target });
const ref = (r: string) => ({ $ref: r });

describe('binding model', () => {
  it('reads and writes one property of an input template', () => {
    expect(bindingOf({ url: 'https://a.example' }, 'url')).toEqual({
      kind: 'literal',
      value: 'https://a.example',
    });
    expect(bindingOf({ url: { $ref: 'run.input.url', default: 'x' } }, 'url')).toEqual({
      kind: 'ref',
      ref: 'run.input.url',
      default: 'x',
    });
    expect(bindingOf({}, 'url')).toEqual({ kind: 'unbound' });
    expect(bindingOf({ $ref: 'run.input' }, 'url')).toEqual({ kind: 'unbound' });

    const set = withBinding({ keep: 1 }, 'url', { kind: 'ref', ref: 'run.input.url' });
    expect(set).toEqual({ keep: 1, url: { $ref: 'run.input.url' } });
    expect(withBinding(set, 'url', { kind: 'ref', ref: 'run.input.u', default: 'd' }).url).toEqual({
      $ref: 'run.input.u',
      default: 'd',
    });
    expect(withBinding(set, 'url', { kind: 'unbound' })).toEqual({ keep: 1 });
    expect(withBinding(set, 'url', { kind: 'literal', value: 'x' })).toEqual({ keep: 1, url: 'x' });
    expect('a' in withBinding({ a: 1 }, 'a', { kind: 'literal', value: undefined })).toBe(false);
  });

  it('knows what a ref template is', () => {
    expect(isRefTemplate({ $ref: 'item' })).toBe(true);
    expect(isRefTemplate({ $ref: 'item', default: 1 })).toBe(true);
    expect(isRefTemplate({ $ref: 'item', other: 1 })).toBe(false);
    expect(isRefTemplate({ $ref: 3 })).toBe(false);
    expect(isRefTemplate([{ $ref: 'item' }])).toBe(false);
  });

  it('lists input properties, with alternatives as optional', () => {
    const http = inputFields(CAPS[0]!.inputSchema);
    expect(http.alternatives).toBe(false);
    expect(http.fields.map((f) => [f.name, f.required, f.kind])).toEqual([
      ['url', true, 'string'],
      ['headers', false, 'json'],
    ]);
    const csv = inputFields(CAPS[1]!.inputSchema);
    expect(csv.alternatives).toBe(true);
    expect(csv.fields.map((f) => [f.name, f.required])).toEqual([
      ['artifact', false],
      ['text', false],
    ]);
    expect(inputFields(undefined).fields).toEqual([]);
  });

  it('lists output paths two levels deep and flags optional ones', () => {
    const paths = outputPaths(CAPS[0]!.outputSchema);
    expect(paths.map((p) => [p.path, p.optional])).toEqual([
      ['status', false],
      ['url', false],
      ['artifact', true],
      ['artifact.key', true],
      ['artifact.size', true],
      ['text', true],
    ]);
    expect(outputPaths(undefined)).toEqual([]);
  });
});

describe('upstream-only sources', () => {
  const nodes = [
    node('start', 'core.manual_trigger'),
    node('http', 'core.http_request', {}, 'Download'),
    node('csv', 'core.parse_csv', {}, 'Parse'),
    node('map', 'core.map_fields', {}, 'Map'),
    node('other', 'core.http_request', {}, 'Elsewhere'),
  ];
  const edges = [edge('http', 'csv'), edge('csv', 'map')];

  it('finds ancestors through any number of connections, never the node itself', () => {
    expect([...ancestorsOf('map', edges)].sort()).toEqual(['csv', 'http']);
    expect([...ancestorsOf('http', edges)]).toEqual([]);
    expect([...ancestorsOf('a', [edge('a', 'b'), edge('b', 'a')])]).toEqual(['b']);
  });

  it('offers only outputs of steps that lead into the node', () => {
    const forMap = stepSources('map', nodes, edges, CAPS);
    const refs = forMap.map((s) => s.ref);
    expect(refs).toContain('nodes.csv.output.records');
    expect(refs).toContain('nodes.http.output.artifact.key');
    expect(refs.some((r) => r.startsWith('nodes.other.'))).toBe(false);
    expect(refs.some((r) => r.startsWith('nodes.map.'))).toBe(false);
    expect(refs.some((r) => r.startsWith('nodes.start.'))).toBe(false);
    expect(stepSources('http', nodes, edges, CAPS)).toEqual([]);
    expect(stepSources('csv', nodes, edges, CAPS).every((s) => s.group === 'Download')).toBe(true);
  });

  it('flags the inside of an artifact as detail and words each source with its group', () => {
    const forMap = stepSources('map', nodes, edges, CAPS);
    const detail = forMap.filter((s) => s.detail).map((s) => s.ref);
    expect(detail).toContain('nodes.http.output.artifact.key');
    expect(forMap.find((s) => s.ref === 'nodes.http.output.artifact')?.detail).toBeUndefined();
    expect(forMap.find((s) => s.ref === 'nodes.csv.output.records')?.detail).toBeUndefined();
    expect(sourceText({ ref: 'x', label: 'url', group: 'Run input', optional: true })).toBe(
      'Run input: url (may be missing)',
    );
    expect(sourceText({ ref: 'x', label: 'records', group: 'Parse', optional: false })).toBe(
      'Parse: records',
    );
  });

  it('turns run input rows and the loop item into sources', () => {
    expect(
      runInputSources([
        { name: 'url', type: 'string', required: true },
        { name: '', type: 'string', required: false },
      ]),
    ).toEqual([{ ref: 'run.input.url', label: 'url', group: 'Run input', optional: false }]);
    expect(ITEM_SOURCES.map((s) => s.ref)).toEqual(['item', 'itemIndex']);
  });
});

describe('auto-wire', () => {
  const nodes = [
    node('http', 'core.http_request', { url: 'https://example.com/a.csv' }),
    node('csv', 'core.parse_csv', {}),
    node('map', 'core.map_fields', {}),
    node('each', 'core.for_each', {}),
  ];

  it('binds a required input to the one upstream property with the same name', () => {
    const edges = [edge('http', 'csv'), edge('csv', 'map')];
    expect(autoWireInput(nodes[2]!, nodes, edges, CAPS)).toEqual({
      records: ref('nodes.csv.output.records'),
    });
  });

  it('wires items from the single upstream records', () => {
    const edges = [edge('http', 'csv'), edge('csv', 'each')];
    expect(autoWireInput(nodes[3]!, nodes, edges, CAPS)).toEqual({ items: ref('nodes.csv.output.records') });
  });

  it('prefers the step connected straight in over an earlier step with the same output name', () => {
    const chain = [
      node('http', 'core.http_request', { url: 'u' }),
      node('csv', 'core.parse_csv', {}),
      node('m1', 'core.map_fields', {}),
      node('m2', 'core.map_fields', {}),
    ];
    const edges = [edge('http', 'csv'), edge('csv', 'm1'), edge('m1', 'm2')];
    expect(autoWireInput(chain[3]!, chain, edges, CAPS)).toEqual({ records: ref('nodes.m1.output.records') });
  });

  it('picks the first complete alternative for a schema with alternatives', () => {
    const edges = [edge('http', 'csv')];
    // http has both artifact and text; only the first alternative (artifact) is wired.
    expect(autoWireInput(nodes[1]!, nodes, edges, CAPS)).toEqual({
      artifact: ref('nodes.http.output.artifact'),
    });
  });

  it('never binds url across two HTTP steps', () => {
    const two = [node('a', 'core.http_request', { url: 'x' }), node('b', 'core.http_request', {})];
    const input = autoWireInput(two[1]!, two, [edge('a', 'b')], CAPS);
    expect(input).toEqual({});
  });

  it('leaves a conflict unbound: two upstream steps with the same output name', () => {
    const many = [
      node('m1', 'core.map_fields', {}),
      node('m2', 'core.map_fields', {}),
      node('m3', 'core.map_fields', {}),
    ];
    const input = autoWireInput(many[2]!, many, [edge('m1', 'm3'), edge('m2', 'm3')], CAPS);
    expect(input).toEqual({});
  });

  it('never changes a binding the user already made', () => {
    const bound = node('map', 'core.map_fields', { records: 'literal' });
    const input = autoWireInput(bound, [nodes[1]!, bound], [edge('csv', 'map')], CAPS);
    expect(input).toBe(bound.data.input);
    const whole = node('map', 'core.map_fields', { $ref: 'run.input' });
    expect(autoWireInput(whole, [nodes[1]!, whole], [edge('csv', 'map')], CAPS)).toBe(whole.data.input);
  });

  it('wires the target of a new connection and returns the same list when nothing changes', () => {
    const edges = [edge('http', 'csv'), edge('csv', 'map')];
    const next = autoWireNode('map', nodes, edges, CAPS);
    expect(next.find((n) => n.id === 'map')?.data.input).toEqual({
      records: ref('nodes.csv.output.records'),
    });
    expect(autoWireNode('http', nodes, edges, CAPS)).toBe(nodes);
    expect(autoWireNode('missing', nodes, edges, CAPS)).toBe(nodes);
  });
});

describe('rebinding after a connection is removed', () => {
  it('drops refs to steps that are no longer upstream, then wires again', () => {
    const nodes = [
      node('http', 'core.http_request', { url: 'u' }),
      node('csv', 'core.parse_csv', { artifact: ref('nodes.http.output.artifact') }),
      node('csv2', 'core.parse_csv', {}),
      node('map', 'core.map_fields', { records: ref('nodes.csv.output.records') }),
    ];
    // csv → map was removed; csv2 → map is connected instead.
    const edges = [edge('http', 'csv'), edge('http', 'csv2'), edge('csv2', 'map')];
    const next = reconcileBindings(nodes, edges, CAPS);
    expect(next.find((n) => n.id === 'map')?.data.input).toEqual({
      records: ref('nodes.csv2.output.records'),
    });
    expect(next.find((n) => n.id === 'csv')?.data.input).toEqual({
      artifact: ref('nodes.http.output.artifact'),
    });
  });

  it('leaves the input unbound when nothing can take its place', () => {
    const nodes = [
      node('csv', 'core.parse_csv', {}),
      node('map', 'core.map_fields', { records: ref('nodes.csv.output.records'), keep: 1 }),
    ];
    const next = reconcileBindings(nodes, [], CAPS);
    expect(next.find((n) => n.id === 'map')?.data.input).toEqual({ keep: 1 });
  });

  it('returns the same array when every binding is still valid', () => {
    const nodes = [
      node('csv', 'core.parse_csv', {}),
      node('map', 'core.map_fields', { records: ref('nodes.csv.output.records') }),
    ];
    expect(reconcileBindings(nodes, [edge('csv', 'map')], CAPS)).toBe(nodes);
  });

  it('only removes refs to steps, not run input, items or literals', () => {
    const keep = {
      a: ref('run.input.url'),
      b: ref('item.url'),
      c: 'text',
      d: [ref('itemIndex')],
    };
    expect(dropStaleRefs(keep, new Set())).toEqual({ value: keep, changed: false });
    expect(
      dropStaleRefs({ a: ref('nodes.gone.output.x'), n: [ref('nodes.gone.output.y'), 1] }, new Set()),
    ).toEqual({
      value: { n: [1] },
      changed: true,
    });
  });
});

describe('auto-wire against the shapes the server really serves', () => {
  // Parse CSV / Parse JSON: `artifact` and `text` are both optional properties; one is needed at run time.
  const real: CanvasCapability[] = [
    CAPS[0]!,
    cap(
      'core.parse_csv',
      { type: 'object', properties: { artifact: { type: 'object' }, text: { type: 'string' } } },
      CAPS[1]!.outputSchema,
    ),
    cap(
      'core.parse_json',
      { type: 'object', properties: { artifact: { type: 'object' }, text: { type: 'string' } } },
      { type: 'object', properties: { records: { type: 'array' } } },
    ),
    CAPS[2]!,
  ];

  it('wires a download into a parser whose artifact and text are both optional properties', () => {
    const nodes = [node('http', 'core.http_request', { url: 'u' }), node('csv', 'core.parse_csv', {})];
    expect(autoWireInput(nodes[1]!, nodes, [edge('http', 'csv')], real)).toEqual({
      artifact: ref('nodes.http.output.artifact'),
    });
  });

  it('does not wire an output that may be absent into a required input', () => {
    const nodes = [node('json', 'core.parse_json', {}), node('map', 'core.map_fields', {})];
    expect(autoWireInput(nodes[1]!, nodes, [edge('json', 'map')], real)).toEqual({});
  });

  it('drops a step reference from a For Each body when its step is no longer upstream', () => {
    const each = {
      ...node('each', 'core.for_each', {}),
      data: {
        ...node('each', 'core.for_each', {}).data,
        config: { body: { input: { url: ref('nodes.csv.output.x'), n: ref('itemIndex') } } },
      },
    };
    const next = reconcileBindings([node('csv', 'core.parse_csv', {}), each], [], real);
    expect((next[1]!.data.config as { body: { input: unknown } }).body.input).toEqual({
      n: ref('itemIndex'),
    });
    expect(reconcileBindings([node('csv', 'core.parse_csv', {}), each], [edge('csv', 'each')], real)[1]).toBe(
      each,
    );
  });
});
