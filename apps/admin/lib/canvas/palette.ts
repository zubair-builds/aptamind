import { CANVAS_STAGES, type CanvasCapability, type CanvasStage } from './types';

/**
 * The steps offered on the palette: existing generic capabilities only. The server list
 * (`GET /api/canvas/capabilities`) is the boundary; this is the curated subset shown today. There
 * is no MCP Source tile: an MCP client capability does not exist (deferred, ADR-0024).
 */
export const PALETTE_TYPES: readonly string[] = [
  'core.http_request',
  'core.browser_fetch',
  'core.parse_csv',
  'core.parse_json',
  'core.map_fields',
  'core.filter',
  'core.dedupe_records',
  'core.for_each',
  'core.if',
  'core.switch',
];

export interface PaletteGroup {
  stage: CanvasStage;
  items: CanvasCapability[];
}

/** Palette items grouped by stage (empty stages omitted), latest version of each type, in palette order. */
export function paletteGroups(capabilities: CanvasCapability[]): PaletteGroup[] {
  const latest = new Map<string, CanvasCapability>();
  for (const c of capabilities) {
    const prev = latest.get(c.type);
    if (!prev || c.version > prev.version) latest.set(c.type, c);
  }
  const items = PALETTE_TYPES.map((t) => latest.get(t)).filter((c): c is CanvasCapability => !!c);
  return CANVAS_STAGES.map((stage) => ({ stage, items: items.filter((c) => c.stage === stage) })).filter(
    (g) => g.items.length > 0,
  );
}

/** The initial `config` of a freshly added step: what the capability needs to be a valid start. */
export function initialConfig(type: string): Record<string, unknown> {
  switch (type) {
    case 'core.http_request':
    case 'core.browser_fetch':
    case 'core.browser_crawl':
      return { scope: { allowedHosts: [] } };
    case 'core.map_fields':
      return { mapping: {} };
    case 'core.for_each':
      return {
        body: {
          capability: { type: 'core.http_request', version: 1 },
          config: { scope: { allowedHosts: [] } },
          input: { url: { $ref: 'item.url' } },
        },
      };
    case 'core.filter':
      return { conditions: [] };
    case 'core.if':
      return { conditions: [] };
    case 'core.switch':
      return { cases: [] };
    case 'core.dedupe_records':
      return { keyPaths: [] };
    default:
      return {};
  }
}
