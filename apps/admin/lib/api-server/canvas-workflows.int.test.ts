import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { allowedCanvasCapabilityTypes, classifyCapability } from './canvas-policy';
import { type ApiHarness, startApiHarness } from './market-test-harness';

/**
 * Canvas-generated WorkflowSpecs are registered through POST /api/workflows.
 * The route validates with the real WorkflowSpec schema and calls catalog.register (idempotent).
 */

let h: ApiHarness;
/** Value the harness (and the process) left, restored after the flag test. */
let canvasFlag: string | undefined;

beforeAll(async () => {
  h = await startApiHarness('canvas-workflows');
  canvasFlag = process.env.CANVAS_AUTHORING_ENABLED;
});

afterEach(() => {
  if (canvasFlag === undefined) delete process.env.CANVAS_AUTHORING_ENABLED;
  else process.env.CANVAS_AUTHORING_ENABLED = canvasFlag;
});

afterAll(async () => {
  await h?.close();
});

const validSpec = {
  key: 'canvas.test.workflow',
  title: 'Canvas test workflow',
  description: 'Registered from the visual canvas',
  nodes: [
    {
      id: 'trigger',
      title: 'Manual trigger',
      capability: { type: 'core.manual_trigger', version: 1 },
      config: {},
      input: {},
    },
  ],
  edges: [],
};

const HOST_SCOPE = { scope: { allowedHosts: ['example.com'] } };

interface CanvasIssueBody {
  nodeId?: string;
  path: string;
  message: string;
  level: string;
  code: string;
}

interface WorkflowListItem {
  _id: string;
  labels: Record<string, string>;
  schedules: unknown[];
}

function step(
  id: string,
  type: string,
  extra: { config?: Record<string, unknown>; input?: Record<string, unknown> } = {},
) {
  return {
    id,
    title: id,
    capability: { type, version: 1 },
    config: extra.config ?? {},
    input: extra.input ?? {},
  };
}

/** A canvas spec with a unique key. `extra` may set edges or labels. */
function canvasSpec(key: string, nodes: ReturnType<typeof step>[], extra: Record<string, unknown> = {}) {
  return { ...validSpec, ...extra, key, nodes };
}

/** `POST /api/workflows` 400 envelope: `error.issues` is an array of structured issues. */
function issuesOf(body: unknown): CanvasIssueBody[] {
  const issues = (body as { error?: { issues?: unknown } }).error?.issues;
  expect(Array.isArray(issues)).toBe(true);
  const list = issues as CanvasIssueBody[];
  for (const issue of list) {
    expect(issue).toEqual(
      expect.objectContaining({
        path: expect.any(String),
        message: expect.any(String),
        level: expect.any(String),
        code: expect.any(String),
      }),
    );
  }
  return list;
}

describe('POST /api/workflows (canvas registration)', () => {
  it('rejects an invalid spec', async () => {
    const res = await h.post('/api/workflows', { key: 'bad', title: 'Bad' });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('registers a valid spec', async () => {
    const res = await h.post('/api/workflows', validSpec);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      key: 'canvas.test.workflow',
      created: true,
    });
    expect((res.body as { version: number }).version).toBeGreaterThan(0);
  });

  it('rejects a second registration of an existing key (title-collision guard)', async () => {
    const second = await h.post('/api/workflows', validSpec);
    expect(second.status).toBe(409);
    expect((second.body as { error?: { message?: string } }).error?.message).toContain('already exists');
  });

  it('rejects a professional.* key', async () => {
    const res = await h.post('/api/workflows', {
      ...validSpec,
      key: 'professional.secret.workflow',
    });
    expect(res.status).toBe(403);
    expect((res.body as { error?: { message?: string } }).error?.message).toContain('reserved');
  });

  it('rejects an unknown step type', async () => {
    const res = await h.post('/api/workflows', {
      ...validSpec,
      key: 'canvas.unknown.step',
      nodes: [
        {
          id: 'bad',
          title: 'Unknown',
          capability: { type: 'core.does_not_exist', version: 1 },
          config: {},
          input: {},
        },
      ],
    });
    expect(res.status).toBe(400);
    expect((res.body as { error?: { message?: string } }).error?.message).toContain('core.does_not_exist@1');
  });

  it('returns structured issues on 400', async () => {
    const res = await h.post('/api/workflows', { key: 'canvas.invalid.shape', title: 'Incomplete' });
    expect(res.status).toBe(400);
    const issues = issuesOf(res.body);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.level === 'error')).toBe(true);
  });

  it('rejects a professional.load_snapshot node', async () => {
    const res = await h.post(
      '/api/workflows',
      canvasSpec('canvas.pro.load', [
        step('load', 'professional.load_snapshot', {
          input: { subjectId: 'subject_1', sourceId: 'source_1', snapshotId: 'snapshot_1' },
        }),
      ]),
    );
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: 'load',
          path: 'nodes.0.capability',
          code: 'capability_not_allowed',
          level: 'error',
        }),
      ]),
    );
  });

  it('rejects a Tier C market capability', async () => {
    const res = await h.post(
      '/api/workflows',
      canvasSpec('canvas.tierc.resolve', [
        step('resolve', 'market.resolve_company', { input: { observationId: 'obs_1' } }),
      ]),
    );
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: 'resolve',
          code: 'capability_not_allowed',
          level: 'error',
        }),
      ]),
    );
  });

  it('rejects a non-canvas key with a key_prefix issue', async () => {
    const res = await h.post('/api/workflows', { ...validSpec, key: 'my.workflow' });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'key', code: 'key_prefix', level: 'error' })]),
    );
  });

  it.each(['market.x.y', 'core.x.y'])('rejects reserved key %s', async (key) => {
    const res = await h.post('/api/workflows', { ...validSpec, key });
    expect(res.status).toBe(403);
    expect((res.body as { error?: { message?: string } }).error?.message).toContain('reserved');
  });

  it('stamps labels.origin=canvas and overrides a client origin', async () => {
    const key = 'canvas.labels.origin';
    const res = await h.post('/api/workflows', {
      ...validSpec,
      key,
      labels: { origin: 'other', note: 'kept' },
    });
    expect(res.status).toBe(201);

    const list = await h.get('/api/workflows');
    expect(list.status).toBe(200);
    const items = (list.body as { items: WorkflowListItem[] }).items;
    const item = items.find((row) => row._id === key);
    expect(item).toBeDefined();
    expect(Array.isArray(item?.schedules)).toBe(true);
    expect(item?.labels).toMatchObject({ origin: 'canvas', note: 'kept' });
  });

  it('rejects for_each bodies that are not allowed or not registered', async () => {
    const body = (capability: { type: string; version: number }, config: Record<string, unknown> = {}) =>
      step('each', 'core.for_each', { config: { body: { capability, config } }, input: { items: [] } });
    const cases: Array<[string, ReturnType<typeof step>, string]> = [
      ['canvas.fe.tierc', body({ type: 'market.resolve_company', version: 1 }), 'capability_not_allowed'],
      ['canvas.fe.pro', body({ type: 'professional.load_snapshot', version: 1 }), 'capability_not_allowed'],
      ['canvas.fe.proto', body({ type: 'toString', version: 1 }), 'unknown_capability'],
      ['canvas.fe.version', body({ type: 'core.map_fields', version: 99 }), 'unknown_capability'],
      [
        'canvas.fe.subwf',
        step('each', 'core.for_each', {
          config: { body: { workflow: { key: 'market.company_import' } } },
          input: { items: [] },
        }),
        'subworkflow_not_allowed',
      ],
    ];
    for (const [key, node, code] of cases) {
      const res = await h.post('/api/workflows', canvasSpec(key, [node]));
      expect(res.status, key).toBe(400);
      expect(
        issuesOf(res.body).map((i) => i.code),
        key,
      ).toContain(code);
      const list = await h.get('/api/workflows');
      expect(
        (list.body as { items: WorkflowListItem[] }).items.some((r) => r._id === key),
        key,
      ).toBe(false);
    }
  });

  it('rejects a subworkflow that is not canvas.*, and a defaultSchedule', async () => {
    const sub = await h.post(
      '/api/workflows',
      canvasSpec('canvas.sub.bad', [
        step('s', 'core.execute_subworkflow', { config: { workflowKey: 'market.company_import' } }),
      ]),
    );
    expect(sub.status).toBe(400);
    expect(issuesOf(sub.body).map((i) => i.code)).toContain('subworkflow_not_allowed');
    const sched = await h.post('/api/workflows', {
      ...validSpec,
      key: 'canvas.sched.bad',
      defaultSchedule: { intervalMinutes: 5, enabled: true },
    });
    expect(sched.status).toBe(400);
    expect(issuesOf(sched.body).map((i) => i.code)).toContain('schedule_not_allowed');
  });

  it('requires scope.allowedHosts on core.http_request', async () => {
    const res = await h.post(
      '/api/workflows',
      canvasSpec('canvas.http.no-scope', [
        step('fetch', 'core.http_request', { input: { url: 'https://example.com/a.csv' } }),
      ]),
    );
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: 'fetch',
          path: 'nodes.0.config.scope.allowedHosts',
          code: 'scope_required',
          level: 'error',
        }),
      ]),
    );
  });
});

describe('POST /api/workflows/validate', () => {
  it('accepts a wired HTTP -> CSV -> map graph against the real capability schemas', async () => {
    const res = await h.post(
      '/api/workflows/validate',
      canvasSpec(
        'canvas.validate.real-graph',
        [
          step('fetch', 'core.http_request', {
            config: HOST_SCOPE,
            input: { url: 'https://example.com/a.csv' },
          }),
          step('parse', 'core.parse_csv', { input: { artifact: { $ref: 'nodes.fetch.output.artifact' } } }),
          step('map', 'core.map_fields', {
            config: { mapping: { name: 'Name' } },
            input: { records: { $ref: 'nodes.parse.output.records' } },
          }),
        ],
        {
          edges: [
            { from: 'fetch', to: 'parse' },
            { from: 'parse', to: 'map' },
          ],
        },
      ),
    );
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssueBody[] };
    expect(body.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(body.ok).toBe(true);
  });

  it('accepts a valid spec', async () => {
    const res = await h.post('/api/workflows/validate', { ...validSpec, key: 'canvas.validate.ok' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
  });

  it('reports bad wiring as per-node issues', async () => {
    const res = await h.post(
      '/api/workflows/validate',
      canvasSpec(
        'canvas.validate.wiring',
        [
          step('trigger', 'core.manual_trigger'),
          step('fetch', 'core.http_request', {
            config: HOST_SCOPE,
            input: { url: { $ref: 'nodes.trigger.output.noSuchField' } },
          }),
        ],
        { edges: [{ from: 'trigger', to: 'fetch' }] },
      ),
    );
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssueBody[] };
    expect(body.ok).toBe(false);
    expect(body.issues.length).toBeGreaterThan(0);
    for (const issue of body.issues) {
      expect(issue).toEqual(
        expect.objectContaining({
          nodeId: expect.any(String),
          path: expect.any(String),
          message: expect.any(String),
          level: expect.any(String),
        }),
      );
    }
    expect(body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: 'fetch', code: 'bad_output_path', level: 'error' }),
      ]),
    );
  });

  it('warns when a config key will be stripped', async () => {
    const res = await h.post(
      '/api/workflows/validate',
      canvasSpec('canvas.validate.stripped', [
        step('fetch', 'core.http_request', {
          config: { ...HOST_SCOPE, sourceType: 'page', endpoint: 'https://example.com' },
          input: { url: 'https://example.com/a.csv' },
        }),
      ]),
    );
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssueBody[] };
    expect(body.ok).toBe(true);
    const stripped = body.issues.filter((issue) => issue.code === 'unknown_config_key');
    expect(stripped.map((issue) => [issue.level, issue.nodeId, issue.path])).toEqual([
      ['warn', 'fetch', 'nodes.0.config.sourceType'],
      ['warn', 'fetch', 'nodes.0.config.endpoint'],
    ]);
  });

  it('refuses professional.load_snapshot', async () => {
    const res = await h.post(
      '/api/workflows/validate',
      canvasSpec('canvas.validate.pro', [
        step('load', 'professional.load_snapshot', {
          input: { subjectId: 'subject_1', sourceId: 'source_1', snapshotId: 'snapshot_1' },
        }),
      ]),
    );
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssueBody[] };
    expect(body.ok).toBe(false);
    expect(body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: 'load', code: 'capability_not_allowed', level: 'error' }),
      ]),
    );
  });

  it('refuses a Tier C capability', async () => {
    const res = await h.post(
      '/api/workflows/validate',
      canvasSpec('canvas.validate.tierc', [
        step('resolve', 'market.resolve_company', { input: { observationId: 'obs_1' } }),
      ]),
    );
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssueBody[] };
    expect(body.ok).toBe(false);
    expect(body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: 'resolve',
          code: 'capability_not_allowed',
          level: 'error',
        }),
      ]),
    );
  });
});

describe('GET /api/canvas/capabilities', () => {
  it('lists Tier A capabilities and hides the rest', async () => {
    const res = await h.get('/api/canvas/capabilities');
    expect(res.status).toBe(200);
    const body = res.body as {
      enabled: boolean;
      items: Array<{ type: string; stage?: string; tier?: string }>;
    };
    expect(body.enabled).toBe(true);
    const http = body.items.filter((item) => item.type === 'core.http_request');
    const csv = body.items.filter((item) => item.type === 'core.parse_csv');
    expect(http.length).toBeGreaterThan(0);
    expect(csv.length).toBeGreaterThan(0);
    expect(http.every((item) => item.stage === 'connect')).toBe(true);
    expect(csv.every((item) => item.stage === 'understand')).toBe(true);

    const types = body.items.map((item) => item.type);
    expect(types).not.toContain('core.schedule_trigger');
    expect(types).not.toContain('market.resolve_company');
    expect(types.some((type) => type.startsWith('professional.'))).toBe(false);
    expect(types.some((type) => type.includes('mcp'))).toBe(false);
    for (const item of body.items) expect(classifyCapability(item.type)).toBe('A');
  });
});

describe('canvas allowlist against the real registry', () => {
  it('has no stale names, no professional types, and read-only market capabilities', () => {
    const registered = h.api.runtime.registry.list();
    const registeredTypes = new Set(registered.map((cap) => cap.type));
    const allowed = allowedCanvasCapabilityTypes();
    // No exceptions: every allowlisted name is a capability the runtime actually has.
    expect(allowed.filter((type) => !registeredTypes.has(type))).toEqual([]);
    expect(allowed.some((type) => type.startsWith('professional.'))).toBe(false);

    const writers = new Set(['market.create_review_item', 'market.propose_job_requirements']);
    for (const cap of registered) {
      if (!allowed.includes(cap.type) || !cap.type.startsWith('market.') || writers.has(cap.type)) continue;
      expect(cap.execution.sideEffects, `${cap.type}@${cap.version}`).toBe(false);
    }
  });
});

describe('CANVAS_AUTHORING_ENABLED', () => {
  it('refuses canvas writes and returns an empty palette when off', async () => {
    const previous = process.env.CANVAS_AUTHORING_ENABLED;
    process.env.CANVAS_AUTHORING_ENABLED = 'false';
    try {
      const validate = await h.post('/api/workflows/validate', {
        ...validSpec,
        key: 'canvas.flag.validate',
      });
      expect(validate.status).toBe(403);
      const create = await h.post('/api/workflows', { ...validSpec, key: 'canvas.flag.create' });
      expect(create.status).toBe(403);
      const caps = await h.get('/api/canvas/capabilities');
      expect(caps.status).toBe(200);
      expect(caps.body).toEqual({ enabled: false, items: [] });
    } finally {
      if (previous === undefined) delete process.env.CANVAS_AUTHORING_ENABLED;
      else process.env.CANVAS_AUTHORING_ENABLED = previous;
    }
  });
});
