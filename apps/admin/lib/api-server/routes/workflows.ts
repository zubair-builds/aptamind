import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { jsonObjectSchema, NotFoundError, pageQuerySchema } from '@aptamind/contracts';
import type { Platform } from '@aptamind/platform';
import { validateCanvasSpec, type CanvasIssue } from '../canvas-lint';
import {
  allowedCanvasCapabilityTypes,
  canvasAuthoringEnabled,
  canvasStage,
  classifyCapability,
  isReservedWorkflowKey,
  stampCanvasLabels,
} from '../canvas-policy';

export async function workflowRoutes(app: FastifyInstance, { platform }: { platform: Platform }) {
  const { runtime, artifactAccess, workflowAccess } = platform;

  /**
   * Generic mutations of a private domain's runs (Professional) are refused exactly like an
   * unknown id (P1.3 review ruling): the same NotFoundError the engine and queries raise.
   */
  async function mutableRun(runId: string): Promise<void> {
    const run = await runtime.engine.runs.findOne({ _id: runId }, { projection: { workflowKey: 1 } });
    if (!run || !workflowAccess.mutableGenerically(run.workflowKey))
      throw new NotFoundError('WorkflowRun', runId);
  }
  async function mutableNodeRun(nodeRunId: string): Promise<void> {
    const nr = await runtime.engine.nodeRuns.findOne({ _id: nodeRunId }, { projection: { workflowKey: 1 } });
    if (!nr || !workflowAccess.mutableGenerically(nr.workflowKey))
      throw new NotFoundError('NodeRun', nodeRunId);
  }

  app.get('/api/capabilities', async () => ({
    items: runtime.registry.list().map((c) => runtime.registry.describe(c)),
  }));

  app.get('/api/workflows', async () => {
    const defs = await runtime.catalog.listDefinitions();
    const schedules = await runtime.scheduler.list();
    return {
      items: defs.map((d) => ({ ...d, schedules: schedules.filter((s) => s.workflowKey === d._id) })),
    };
  });

  app.get('/api/workflows/:key', async (req) => {
    const { key } = z.object({ key: z.string() }).parse(req.params);
    const versions = await runtime.catalog.listVersions(key);
    const runs = await runtime.queries.listRuns({ workflowKey: key, limit: 20, offset: 0 });
    return { key, versions, runs: runs.items };
  });

  app.post('/api/workflows/:key/runs', async (req, reply) => {
    const { key } = z.object({ key: z.string() }).parse(req.params);
    // Private domains' workflows (Professional) start only through their own services.
    if (!workflowAccess.startableGenerically(key)) throw new NotFoundError('Workflow', key);
    const body = z
      .object({
        input: jsonObjectSchema.default({}),
        version: z.number().int().positive().optional(),
        idempotencyKey: z.string().optional(),
      })
      .parse(req.body ?? {});
    // A generic run route must not bypass a source's launch rules (upload-only providers: their
    // pinned workflow, on an uploaded snapshot).
    await platform.market.sources.assertWorkflowRunAllowed(key, body.input);
    const run = await runtime.engine.startRun({
      workflowKey: key,
      version: body.version,
      input: body.input,
      idempotencyKey: body.idempotencyKey,
      labels: typeof body.input.sourceId === 'string' ? { sourceId: body.input.sourceId } : {},
      trigger: { kind: 'manual', actor: { kind: req.ctx.actor.kind, id: req.ctx.actor.id } },
    });
    return reply.status(202).send({ runId: run._id, state: run.state });
  });

  app.get('/api/schedules', async () => ({ items: await runtime.scheduler.list() }));

  app.post('/api/schedules/:id/:action', async (req) => {
    const { id, action } = z
      .object({ id: z.string(), action: z.enum(['enable', 'disable']) })
      .parse(req.params);
    await runtime.scheduler.setEnabled(id, action === 'enable');
    return { ok: true };
  });

  app.get('/api/runs', async (req) => {
    const q = pageQuerySchema
      .extend({
        workflowKey: z.string().optional(),
        state: z.string().optional(),
        sourceId: z.string().optional(),
        parentRunId: z.string().optional(),
        all: z.enum(['true', 'false']).default('false'),
      })
      .parse(req.query);
    const { sourceId, ...rest } = q;
    return runtime.queries.listRuns({
      ...rest,
      labels: sourceId ? { sourceId } : undefined,
      topLevelOnly: q.all !== 'true',
    });
  });

  app.get('/api/runs/stats', async (req) => {
    const { hours } = z
      .object({
        hours: z.coerce
          .number()
          .min(1)
          .max(24 * 30)
          .default(24),
      })
      .parse(req.query);
    return runtime.queries.stats(new Date(Date.now() - hours * 3600_000));
  });

  app.get('/api/runs/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const detail = await runtime.queries.getRunDetail(id);
    // FE-P6: a private domain's artifact refs (size, sha256) are not listed here.
    return { ...detail, artifacts: await artifactAccess.listableRunArtifacts(detail.run, detail.artifacts) };
  });

  /** Canvas write routes are refused when CANVAS_AUTHORING_ENABLED is off (ADR-0024). */
  const canvasDisabled = (reply: FastifyReply) =>
    reply.status(403).send({
      error: { code: 'forbidden', message: 'Canvas authoring is disabled (CANVAS_AUTHORING_ENABLED).' },
    });

  /** The capabilities a canvas workflow may use, with their schemas (the palette's source). */
  app.get('/api/canvas/capabilities', async () => {
    if (!canvasAuthoringEnabled()) return { enabled: false, items: [] };
    const allowed = new Set(allowedCanvasCapabilityTypes());
    return {
      enabled: true,
      items: runtime.registry
        .list()
        .filter((c) => allowed.has(c.type))
        .map((c) => ({
          ...runtime.registry.describe(c),
          stage: canvasStage(c.type),
          tier: classifyCapability(c.type),
        })),
    };
  });

  /** Dry run: policy + runtime static checks + wiring lint, as structured per-node issues. */
  app.post('/api/workflows/validate', async (req, reply) => {
    if (!canvasAuthoringEnabled()) return canvasDisabled(reply);
    const { ok, issues } = validateCanvasSpec(runtime.registry, req.body);
    return { ok, issues };
  });

  const summarize = (issues: CanvasIssue[]): string => {
    const errors = issues.filter((i) => i.level === 'error');
    const unknown = [
      ...new Set(
        errors
          .filter((i) => i.code === 'unknown_capability')
          .map((i) => i.message.replace(/^Unknown step type /, '')),
      ),
    ];
    if (unknown.length > 0) return `Unknown step types: ${unknown.join(', ')}`;
    return `Workflow is invalid: ${errors[0]?.message ?? 'see issues'}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`;
  };

  app.post('/api/workflows', async (req, reply) => {
    if (!canvasAuthoringEnabled()) return canvasDisabled(reply);
    const { ok, issues, spec } = validateCanvasSpec(runtime.registry, req.body);

    // Canvas must never create or version private-domain or code-owned workflows.
    const key = spec?.key ?? '';
    if (spec && (isReservedWorkflowKey(key) || !workflowAccess.startableGenerically(key))) {
      return reply.status(403).send({
        error: { code: 'forbidden', message: `Workflow key ${key} is reserved. Choose a different key.` },
      });
    }
    if (!ok || !spec) {
      return reply.status(400).send({
        error: { code: 'validation_error', message: summarize(issues), issues },
      });
    }

    // Title-collision guard: refuse to create a new version of an existing key.
    const versions = await runtime.catalog.listVersions(spec.key);
    if (versions.length > 0) {
      return reply.status(409).send({
        error: {
          code: 'conflict',
          message: `A workflow with key ${spec.key} already exists. Rename it.`,
        },
      });
    }

    // Everything registered here is canvas-origin: the label rides on every run of the workflow.
    const result = await runtime.catalog.register({ ...spec, labels: stampCanvasLabels(spec.labels) });
    return reply.status(result.created ? 201 : 200).send({
      key: spec.key,
      version: result.version.version,
      created: result.created,
      issues,
    });
  });

  app.post('/api/runs/:id/cancel', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await mutableRun(id);
    return { run: await runtime.engine.cancelRun(id, req.ctx.actor) };
  });

  app.get('/api/node-runs/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    return runtime.queries.getNodeRun(id);
  });

  app.get('/api/node-runs/:id/chunks', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const q = pageQuerySchema.parse(req.query);
    return runtime.queries.listChunks(id, q.limit, q.offset);
  });

  app.post('/api/node-runs/:id/retry', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await mutableNodeRun(id);
    return { nodeRun: await runtime.engine.retryNodeRun(id, req.ctx.actor) };
  });

  app.post('/api/node-runs/:id/resume', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await mutableNodeRun(id);
    const body = z.object({ payload: jsonObjectSchema.default({}) }).parse(req.body ?? {});
    return { nodeRun: await runtime.engine.resumeNodeRun(id, body.payload, req.ctx.actor) };
  });
}
