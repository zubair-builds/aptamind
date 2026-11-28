import { describe, expect, it } from 'vitest';
import { initialConfig, paletteGroups, PALETTE_TYPES } from './palette';
import type { CanvasCapability } from './types';

const cap = (type: string, stage: CanvasCapability['stage'], version = 1): CanvasCapability => ({
  type,
  version,
  key: `${type}@${version}`,
  title: type,
  description: '',
  category: 'x',
  stage,
  tier: 'A',
  configSchema: {},
  inputSchema: {},
  outputSchema: {},
});

describe('paletteGroups', () => {
  it('has no MCP Source (or any not-yet-existing capability)', () => {
    expect(PALETTE_TYPES.some((t) => /mcp/i.test(t))).toBe(false);
    const groups = paletteGroups([cap('core.mcp_call', 'connect'), cap('core.http_request', 'connect')]);
    expect(groups.flatMap((g) => g.items.map((i) => i.type))).toEqual(['core.http_request']);
  });

  it('groups by server stage in stage order, omits empty stages, uses the latest version', () => {
    const groups = paletteGroups([
      cap('core.for_each', 'control'),
      cap('core.parse_csv', 'understand'),
      cap('core.http_request', 'connect', 1),
      cap('core.http_request', 'connect', 2),
      cap('core.map_fields', 'enrich'),
      cap('market.resolve_company', 'act'), // not curated
    ]);
    expect(groups.map((g) => g.stage)).toEqual(['connect', 'understand', 'enrich', 'control']);
    expect(groups[0]?.items[0]?.version).toBe(2);
  });
});

describe('initialConfig', () => {
  it('starts steps in a shape the server can validate', () => {
    expect(initialConfig('core.http_request')).toEqual({ scope: { allowedHosts: [] } });
    expect(initialConfig('core.map_fields')).toEqual({ mapping: {} });
    expect(initialConfig('core.for_each')).toMatchObject({
      body: { capability: { type: 'core.http_request' } },
    });
    expect(initialConfig('core.parse_csv')).toEqual({});
  });
});
