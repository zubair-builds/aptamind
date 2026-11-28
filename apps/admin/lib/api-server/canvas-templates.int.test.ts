import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSpec } from '../canvas/model';
import { instantiateTemplate, TEMPLATES } from '../canvas/templates';
import type { CanvasCapability, CanvasIssue } from '../canvas/types';
import { type ApiHarness, startApiHarness } from './market-test-harness';

/**
 * Every canvas template must validate and register against the REAL capability registry (the
 * regression for "HTTP + CSV fails on map_3 mapping"), and a second registration hits the 409 guard.
 */

let h: ApiHarness;
let caps: CanvasCapability[];

beforeAll(async () => {
  h = await startApiHarness('canvas-templates');
  const res = await h.get('/api/canvas/capabilities');
  caps = (res.body as { items: CanvasCapability[] }).items;
});

afterAll(async () => {
  await h?.close();
});

const specOf = (id: string) => {
  const t = TEMPLATES.find((x) => x.id === id)!;
  const inst = instantiateTemplate(t, caps);
  return buildSpec(inst.title, inst.nodes, inst.edges);
};

describe('canvas templates against the real registry', () => {
  it.each(TEMPLATES.map((t) => t.id))('%s validates without errors', async (id) => {
    const res = await h.post('/api/workflows/validate', specOf(id));
    expect(res.status).toBe(200);
    const body = res.body as { ok: boolean; issues: CanvasIssue[] };
    expect(body.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(body.ok).toBe(true);
  });

  it.each(TEMPLATES.map((t) => t.id))(
    '%s registers (201) and is then refused as a duplicate (409)',
    async (id) => {
      const spec = specOf(id);
      const created = await h.post('/api/workflows', spec);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({ key: spec.key, created: true });
      const again = await h.post('/api/workflows', spec);
      expect(again.status).toBe(409);
    },
  );

  it('offers every palette capability the templates use, and no MCP step', () => {
    const types = new Set(caps.map((c) => c.type));
    for (const t of TEMPLATES) for (const n of t.nodes) expect(types.has(n.type)).toBe(true);
    expect([...types].some((t) => /mcp/i.test(t))).toBe(false);
  });
});
