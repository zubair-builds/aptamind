import { describe, expect, it } from 'vitest';
import {
  allowedCanvasCapabilityTypes,
  canvasAuthoringEnabled,
  canvasStage,
  classifyCapability,
  isCanvasCapabilityAllowed,
  keyIssues,
  scanSpec,
  stampCanvasLabels,
  type CanvasTier,
} from './canvas-policy';

const TIER_A = [
  'core.manual_trigger',
  'core.for_each',
  'core.if',
  'core.switch',
  'core.execute_subworkflow',
  'core.http_request',
  'core.browser_fetch',
  'core.browser_crawl',
  'core.load_artifact',
  'core.parse_csv',
  'core.parse_json',
  'core.ai_extract',
  'core.map_fields',
  'core.filter',
  'core.dedupe_records',
  'core.store_artifact',
  'market.locate_sponsor_register_csv',
  'market.locate_register_download',
  'market.parse_register_snapshot',
  'market.determine_employment_intelligence',
  'market.interpret_job',
  'market.map_company_directory',
  'market.map_ats_board_directory',
  'market.select_companies_for_discovery',
  'market.select_jobs_due_verification',
  'market.select_outdated_job_interpretations',
  'market.dataset_import_report',
  'market.report_reinterpret_backfill',
  'market.create_review_item',
  'market.propose_job_requirements',
];

describe('classifyCapability', () => {
  it.each(TIER_A)('%s is Tier A (allowed)', (type) => {
    expect(classifyCapability(type)).toBe('A');
    expect(isCanvasCapabilityAllowed(type)).toBe(true);
    expect(canvasStage(type)).toBeDefined();
  });

  const refused: Array<[CanvasTier, string[]]> = [
    [
      'B',
      [
        'market.acquire_snapshot',
        'market.create_company_observation',
        'market.write_lifecycle_signals',
        'market.write_company_change_signals',
        'market.check_dataset_unchanged',
      ],
    ],
    [
      'C',
      [
        'market.resolve_company',
        'market.reconcile_company',
        'market.process_company_observation',
        'market.ingest_job_observation',
        'market.finalize_dataset_import',
        'market.process_sponsor_row',
        'market.register_job_source',
        'market.discover_careers',
        'market.verify_job',
        'market.reconcile_job',
        'market.freshness_sweep',
        'market.retention_sweep',
        'market.recompute_source_jobs',
        'market.sweep_recorded_evidence',
        'market.some_future_capability',
      ],
    ],
    ['private', ['professional.load_snapshot', 'professional.extract_structured']],
    ['unlisted', ['core.schedule_trigger', 'core.mcp_call', 'core.does_not_exist', 'other.thing']],
  ];
  for (const [tier, types] of refused) {
    it.each(types)(`%s is ${tier} (refused)`, (type) => {
      expect(classifyCapability(type)).toBe(tier);
      expect(isCanvasCapabilityAllowed(type)).toBe(false);
    });
  }

  it.each(['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty'])(
    'object prototype name %s is never Tier A',
    (type) => {
      expect(classifyCapability(type)).toBe('unlisted');
      expect(isCanvasCapabilityAllowed(type)).toBe(false);
      expect(canvasStage(type)).toBeUndefined();
    },
  );

  it('allowedCanvasCapabilityTypes lists exactly the Tier A table', () => {
    expect([...allowedCanvasCapabilityTypes()].sort()).toEqual([...TIER_A].sort());
  });
});

describe('keyIssues', () => {
  it('accepts canvas.* keys', () => expect(keyIssues('canvas.my.flow')).toEqual([]));
  it.each(['professional.x.y', 'market.x.y', 'core.x.y'])('%s is reserved', (key) => {
    expect(keyIssues(key)).toMatchObject([{ path: 'key', code: 'reserved_key', level: 'error' }]);
  });
  it('asks for the canvas prefix on any other key', () => {
    expect(keyIssues('my.flow')).toMatchObject([{ code: 'key_prefix' }]);
  });
});

describe('stampCanvasLabels', () => {
  it('adds origin=canvas and overrides a client-supplied origin', () => {
    expect(stampCanvasLabels(undefined)).toEqual({ origin: 'canvas' });
    expect(stampCanvasLabels({ team: 'a', origin: 'code' })).toEqual({ team: 'a', origin: 'canvas' });
  });
});

describe('canvasAuthoringEnabled', () => {
  it('is on unless explicitly turned off', () => {
    expect(canvasAuthoringEnabled({})).toBe(true);
    expect(canvasAuthoringEnabled({ CANVAS_AUTHORING_ENABLED: 'true' })).toBe(true);
    expect(canvasAuthoringEnabled({ CANVAS_AUTHORING_ENABLED: '' })).toBe(true);
    for (const v of ['false', 'FALSE', ' 0 ', 'off', 'No'])
      expect(canvasAuthoringEnabled({ CANVAS_AUTHORING_ENABLED: v })).toBe(false);
  });
});

type Node = { id: string; capability: { type: string; version: number }; config?: Record<string, unknown> };
const node = (id: string, type: string, config: Record<string, unknown> = {}): Node => ({
  id,
  capability: { type, version: 1 },
  config,
});
const scan = (nodes: Node[], key = 'canvas.t.flow') =>
  scanSpec({ key, nodes: nodes.map((n) => ({ ...n, config: n.config ?? {} })) } as never);

const SCOPE = { scope: { allowedHosts: ['example.com'] } };

describe('scanSpec', () => {
  it('passes an allowed graph', () => {
    expect(scan([node('t', 'core.manual_trigger'), node('p', 'core.parse_csv')])).toEqual([]);
  });

  it('rejects disallowed capabilities with the node id and path', () => {
    const issues = scan([node('t', 'core.manual_trigger'), node('x', 'professional.load_snapshot')]);
    expect(issues).toMatchObject([
      { nodeId: 'x', path: 'nodes.1.capability', code: 'capability_not_allowed' },
    ]);
    expect(issues[0]?.message).toContain('private domain');
    expect(scan([node('w', 'market.write_lifecycle_signals')])[0]?.message).toContain('not enabled');
    expect(scan([node('r', 'market.resolve_company')])[0]?.message).toContain('canonical');
  });

  it('reports a bad key alongside node issues', () => {
    const issues = scan([node('x', 'professional.load_snapshot')], 'professional.k.k');
    expect(issues.map((i) => i.code)).toEqual(['reserved_key', 'capability_not_allowed']);
  });

  describe('core.for_each bodies', () => {
    const forEach = (body: Record<string, unknown>) => node('fe', 'core.for_each', { body });

    it('refuses a disallowed body capability', () => {
      const issues = scan([forEach({ capability: { type: 'market.resolve_company', version: 1 } })]);
      expect(issues).toMatchObject([
        { nodeId: 'fe', path: 'nodes.0.config.body.capability', code: 'capability_not_allowed' },
      ]);
    });

    it('recurses through a nested for_each', () => {
      const inner = {
        capability: { type: 'core.for_each', version: 1 },
        config: { body: { capability: { type: 'professional.extract_structured', version: 1 } } },
      };
      const issues = scan([forEach(inner)]);
      expect(issues).toMatchObject([
        { path: 'nodes.0.config.body.config.body.capability', code: 'capability_not_allowed' },
      ]);
    });

    it('accepts an allowed body', () => {
      expect(scan([forEach({ capability: { type: 'core.map_fields', version: 1 } })])).toEqual([]);
    });

    it('only allows canvas.* subworkflow bodies', () => {
      expect(scan([forEach({ workflow: { key: 'canvas.child' } })])).toEqual([]);
      expect(scan([forEach({ workflow: { key: 'market.import' } })])).toMatchObject([
        { path: 'nodes.0.config.body.workflow.key', code: 'subworkflow_not_allowed' },
      ]);
    });

    it('applies the same rules to an execute_subworkflow body', () => {
      const body = (key: string) =>
        forEach({
          capability: { type: 'core.execute_subworkflow', version: 1 },
          config: { workflowKey: key },
        });
      expect(scan([body('canvas.child')])).toEqual([]);
      expect(scan([body('professional.secret')])).toMatchObject([
        { path: 'nodes.0.config.body.config.workflowKey', code: 'subworkflow_not_allowed' },
      ]);
    });
  });

  it('allows core.execute_subworkflow only for a canvas.* child', () => {
    expect(scan([node('s', 'core.execute_subworkflow', { workflowKey: 'canvas.child' })])).toEqual([]);
    for (const config of [{ workflowKey: 'market.company_import' }, { workflowKey: 'professional.x' }, {}])
      expect(scan([node('s', 'core.execute_subworkflow', config)])).toMatchObject([
        { nodeId: 's', code: 'subworkflow_not_allowed' },
      ]);
  });

  describe('host scope', () => {
    it.each(['core.http_request', 'core.browser_fetch', 'core.browser_crawl'])(
      '%s needs scope.allowedHosts',
      (type) => {
        for (const config of [
          {},
          { scope: {} },
          { scope: { allowedHosts: [] } },
          { scope: { allowedHosts: [''] } },
          { scope: { allowedHosts: ['*'] } },
          { scope: { allowedHosts: ['co.uk'] } },
          { scope: { allowedHosts: ['github.io'] } },
          { scope: { allowedHosts: [' example.com'] } },
          { scope: { allowedHosts: ['example.com', 'com'] } },
          { scope: { allowedHosts: ['com'] } },
          { scope: { allowedHosts: ['*.example.com'] } },
          { scope: { allowedHosts: ['127.0.0.1'] } },
          { scope: { allowedHosts: ['example.com', '10.0.0.5'] } },
          { scope: { allowedHosts: ['169.254.169.254'] } },
          { scope: { allowedHosts: ['127.1'] } },
          { scope: { allowedHosts: ['0x7f.0.0.1'] } },
          { scope: { allowedHosts: ['0177.0.0.1'] } },
          { scope: { allowedHosts: ['[::1]'] } },
          { scope: { allowedHosts: ['::1'] } },
          { scope: { allowedHosts: ['2001:db8::1'] } },
          { scope: { allowedHosts: ['::ffff:127.0.0.1'] } },
          { scope: { allowedHosts: ['example.com/path'] } },
          { scope: { allowedHosts: ['example.com:8080'] } },
          { scope: { allowedHosts: [42] } },
        ])
          expect(scan([node('n', type, config)])).toMatchObject([
            { nodeId: 'n', path: 'nodes.0.config.scope.allowedHosts', code: 'scope_required' },
          ]);
        expect(scan([node('n', type, SCOPE)])).toEqual([]);
      },
    );

    it('accepts names with digits that are not IP literals', () => {
      for (const host of [
        '1password.com',
        'a1.example.com',
        'api-2.example.co',
        'example.com',
        'x.123abc.org',
      ])
        expect(scan([node('n', 'core.http_request', { scope: { allowedHosts: [host] } })])).toEqual([]);
    });

    it('also applies to a scoped capability used as a for_each body', () => {
      const bodyOf = (config?: Record<string, unknown>) =>
        node('fe', 'core.for_each', {
          body: { capability: { type: 'core.http_request', version: 1 }, config },
        });
      expect(scan([bodyOf()])).toMatchObject([
        { path: 'nodes.0.config.body.config.scope.allowedHosts', code: 'scope_required' },
      ]);
      expect(scan([bodyOf(SCOPE)])).toEqual([]);
    });
  });

  it('rejects defaultSchedule (scheduling is out of scope)', () => {
    const issues = scanSpec({
      key: 'canvas.t.flow',
      nodes: [{ id: 't', capability: { type: 'core.manual_trigger', version: 1 }, config: {} }],
      defaultSchedule: { intervalMinutes: 5 },
    } as never);
    expect(issues).toMatchObject([{ path: 'defaultSchedule', code: 'schedule_not_allowed' }]);
  });

  it('stops at a for_each nesting depth limit instead of recursing forever', () => {
    let body: Record<string, unknown> = { capability: { type: 'core.map_fields', version: 1 } };
    for (let i = 0; i < 20; i++)
      body = { capability: { type: 'core.for_each', version: 1 }, config: { body } };
    const issues = scan([node('fe', 'core.for_each', { body })]);
    expect(issues.map((i) => i.code)).toContain('too_deep');
  });
});
