import { describe, expect, it } from 'vitest';
import { buildSpec } from './model';
import { PALETTE_TYPES } from './palette';
import { instantiateTemplate, TEMPLATES } from './templates';
import type { CanvasCapability } from './types';

const caps: CanvasCapability[] = [...new Set(TEMPLATES.flatMap((t) => t.nodes.map((n) => n.type)))].map(
  (type) => ({
    type,
    version: 1,
    key: `${type}@1`,
    title: type,
    description: '',
    category: 'x',
    stage: 'connect',
    tier: 'A',
    configSchema: {},
    inputSchema: {},
    outputSchema: {},
  }),
);

describe('templates', () => {
  it.each(TEMPLATES)('$id is a consistent graph of palette steps with real config', (t) => {
    const ids = t.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const n of t.nodes) expect(PALETTE_TYPES).toContain(n.type);
    for (const e of t.edges) {
      expect(ids).toContain(e.source);
      expect(ids).toContain(e.target);
    }
    const spec = buildSpec(t.title, instantiateTemplate(t, caps).nodes, t.edges);
    expect(spec.key).toMatch(/^canvas\.[a-z0-9.]+$/);
    expect(JSON.stringify(spec)).not.toMatch(/sourceType|sourceName|mcpServer|"endpoint"|core\.mcp_call/);
    // Every http step is host-scoped (ADR-0024).
    for (const n of spec.nodes.filter((x) => x.capability.type === 'core.http_request'))
      expect((n.config.scope as { allowedHosts: string[] }).allowedHosts.length).toBeGreaterThan(0);
  });

  it.each(TEMPLATES)('$id has a Start node and its run input is declared in the input schema', (t) => {
    const inst = instantiateTemplate(t, caps);
    expect(inst.nodes[0]).toMatchObject({ id: 'start', data: { capabilityType: 'core.manual_trigger' } });
    const spec = buildSpec(inst.title, inst.nodes, inst.edges);
    expect(spec.nodes[0]).toMatchObject({ id: 'start', capability: { type: 'core.manual_trigger' } });
    // Every run.input name a step reads is declared, so validation raises no unknown_run_input warning.
    const used = [
      ...JSON.stringify(spec.nodes.map((n) => n.input)).matchAll(/run\.input\.([A-Za-z0-9_-]+)/g),
    ].map((m) => m[1]);
    const declared = Object.keys((spec.inputSchema as { properties?: object } | undefined)?.properties ?? {});
    for (const name of used) expect(declared).toContain(name);
  });

  it('has distinct ids and titles', () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    expect(new Set(TEMPLATES.map((t) => t.title)).size).toBe(TEMPLATES.length);
  });

  it('refuses a template whose capability the server does not offer', () => {
    expect(() => instantiateTemplate(TEMPLATES[0]!, [])).toThrow(/does not offer/);
  });
});
