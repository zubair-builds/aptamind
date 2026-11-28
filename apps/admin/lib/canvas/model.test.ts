import { describe, expect, it } from 'vitest';
import {
  buildSpec,
  countByLevel,
  hasUserContent,
  issuesAt,
  issuesForNode,
  pathInNode,
  pruneUndefined,
  specSignature,
  visibleBanner,
  workflowKey,
  type CanvasNodeData,
} from './model';

const data = (over: Partial<CanvasNodeData> = {}): CanvasNodeData => ({
  label: 'Download',
  stage: 'connect',
  capabilityType: 'core.http_request',
  capabilityVersion: 1,
  config: { scope: { allowedHosts: ['example.com'] } },
  ...over,
});

describe('workflowKey', () => {
  it('prefixes canvas. and slugs the title', () => {
    expect(workflowKey('HTTP + CSV Map')).toBe('canvas.http.csv.map');
    expect(workflowKey('  Ünïcode ✓ ')).toBe('canvas.unicode');
    expect(workflowKey('!!!')).toBe('canvas.workflow');
  });
});

describe('buildSpec', () => {
  it('emits real config and input, ordering edges, and no source descriptor', () => {
    const spec = buildSpec(
      'My flow',
      [
        { id: 'a', data: data({ input: { url: 'https://example.com/x.csv' } }) },
        { id: 'b', data: data({ label: 'Parse', capabilityType: 'core.parse_csv', config: {} }) },
      ],
      [{ source: 'a', target: 'b' }],
    );
    expect(spec.key).toBe('canvas.my.flow');
    expect(spec.nodes[0]).toEqual({
      id: 'a',
      title: 'Download',
      capability: { type: 'core.http_request', version: 1 },
      config: { scope: { allowedHosts: ['example.com'] } },
      input: { url: 'https://example.com/x.csv' },
    });
    expect(spec.nodes[1]?.input).toEqual({});
    expect(spec.edges).toEqual([{ from: 'a', to: 'b' }]);
    expect(JSON.stringify(spec)).not.toMatch(/sourceType|sourceName|endpoint|mcpServer/);
  });

  it('drops undefined leaves from config and input', () => {
    const spec = buildSpec(
      't',
      [{ id: 'a', data: data({ config: { a: undefined, b: { c: undefined, d: 1 } } }) }],
      [],
    );
    expect(spec.nodes[0]?.config).toEqual({ b: { d: 1 } });
    expect(pruneUndefined([1, undefined, { x: undefined }])).toEqual([1, undefined, {}]);
  });
});

describe('buildSpec with a Start node', () => {
  const start = (runInput: CanvasNodeData['runInput']) => ({
    id: 'start',
    data: data({
      label: 'Start',
      capabilityType: 'core.manual_trigger',
      config: {},
      runInput,
    }),
  });
  const step = (id: string) => ({
    id,
    data: data({ label: id, capabilityType: 'core.parse_csv', config: {} }),
  });

  it('emits Start first as core.manual_trigger bound to the run input, wired to every entry step', () => {
    const spec = buildSpec(
      'Flow',
      [step('a'), step('b'), step('c'), start([{ name: 'url', type: 'string', required: true }])],
      [{ source: 'a', target: 'c' }],
    );
    expect(spec.nodes[0]).toMatchObject({
      id: 'start',
      capability: { type: 'core.manual_trigger', version: 1 },
      input: { payload: { $ref: 'run.input' } },
    });
    expect(spec.edges).toEqual([
      { from: 'start', to: 'a' },
      { from: 'start', to: 'b' },
      { from: 'a', to: 'c' },
    ]);
    expect(spec.inputSchema).toEqual({
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    });
  });

  it('has no input schema without named run inputs, and no Start edges without a Start node', () => {
    expect(
      buildSpec('F', [start([{ name: '  ', type: 'string', required: false }]), step('a')], []).inputSchema,
    ).toBe(undefined);
    expect(buildSpec('F', [step('a')], []).edges).toEqual([]);
  });

  it('emits a branch edge as when.branch', () => {
    const spec = buildSpec(
      'F',
      [step('g'), step('y'), step('n')],
      [
        { source: 'g', target: 'y', data: { branch: 'true' } },
        { source: 'g', target: 'n' },
      ],
    );
    expect(spec.edges).toEqual([
      { from: 'g', to: 'y', when: { branch: 'true' } },
      { from: 'g', to: 'n' },
    ]);
  });
});

describe('hasUserContent', () => {
  it('counts a step, not the Start node or an empty canvas', () => {
    const start = { id: 'start', data: data({ capabilityType: 'core.manual_trigger', config: {} }) };
    expect(hasUserContent([])).toBe(false);
    expect(hasUserContent([start])).toBe(false);
    expect(hasUserContent([start, { id: 'a', data: data() }])).toBe(true);
    expect(hasUserContent([{ id: 'a', data: data() }])).toBe(true);
  });
});

describe('banner', () => {
  it('is visible only for the graph it was about, so any edit clears it', () => {
    const s1 = specSignature(buildSpec('t', [{ id: 'a', data: data() }], []));
    const edited = specSignature(
      buildSpec('t', [{ id: 'a', data: data({ config: { scope: { allowedHosts: ['other.com'] } } }) }], []),
    );
    const banner = { signature: s1, tone: 'error' as const, message: 'nope' };
    expect(visibleBanner(banner, s1)).toBe(banner);
    expect(visibleBanner(banner, edited)).toBeNull();
    expect(visibleBanner(null, s1)).toBeNull();
  });
});

describe('issues helpers', () => {
  const issues = [
    { nodeId: 'a', path: 'nodes.0.config.mapping.name', message: 'm', level: 'error' as const, code: 'x' },
    { nodeId: 'a', path: 'nodes.0.input.url', message: 'i', level: 'warn' as const, code: 'y' },
    { nodeId: 'b', path: 'nodes.1.config', message: 'b', level: 'error' as const, code: 'z' },
    { path: 'edges', message: 'g', level: 'error' as const, code: 'g' },
  ];
  it('filters by node and by path inside the node', () => {
    expect(issuesForNode(issues, 'a')).toHaveLength(2);
    expect(pathInNode('nodes.12.config.a.b')).toBe('config.a.b');
    expect(pathInNode('edges')).toBeUndefined();
    expect(issuesAt(issuesForNode(issues, 'a'), 'config.mapping')).toHaveLength(1);
    expect(issuesAt(issuesForNode(issues, 'a'), 'config.map')).toHaveLength(0);
    expect(countByLevel(issues)).toEqual({ errors: 3, warnings: 1 });
  });
});

describe('workflowKey limits', () => {
  it('stays within the registry key length', () => {
    const key = workflowKey('a'.repeat(300));
    expect(key.length).toBeLessThanOrEqual(128);
    expect(key.startsWith('canvas.')).toBe(true);
  });
});
