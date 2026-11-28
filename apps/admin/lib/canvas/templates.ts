import type { CanvasNodeData } from './model';
import { START_CAPABILITY, START_ID, START_INPUT, type RunInputRow } from './start';
import type { CanvasCapability } from './types';

/**
 * Starter graphs. Each is a real, valid canvas workflow: config comes from the capability schemas
 * and every step has its input bound, so it registers against the real registry as it stands
 * (`templates.int.test.ts` is the regression). Nothing in a template is a source descriptor.
 */

export interface TemplateNode {
  id: string;
  type: string;
  label: string;
  config: Record<string, unknown>;
  input: unknown;
  position: { x: number; y: number };
}

export interface CanvasTemplate {
  id: string;
  /** Button text. */
  name: string;
  /** Workflow title used while the canvas still has the default title. */
  title: string;
  /** Run input rows of the Start node; the first steps bind to them. */
  runInput: RunInputRow[];
  nodes: TemplateNode[];
  edges: Array<{ source: string; target: string }>;
}

const SCOPE = { allowedHosts: ['example.com'], allowSubdomains: true };
const out = (node: string, path: string) => ({ $ref: `nodes.${node}.output.${path}` });
/** Run input `url`, with the example address as the default so the template runs without input. */
const urlInput = (fallback: string): RunInputRow => ({
  name: 'url',
  type: 'string',
  required: false,
  description: `Address to download. Defaults to ${fallback}`,
});
const fromRunUrl = (fallback: string) => ({ url: { $ref: 'run.input.url', default: fallback } });

export const TEMPLATES: CanvasTemplate[] = [
  {
    id: 'http-csv-map',
    name: 'HTTP + CSV → Map fields',
    title: 'HTTP CSV map',
    runInput: [urlInput('https://example.com/directory.csv')],
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Download CSV',
        config: { scope: SCOPE },
        input: fromRunUrl('https://example.com/directory.csv'),
        position: { x: 40, y: 120 },
      },
      {
        id: 'csv',
        type: 'core.parse_csv',
        label: 'Parse CSV',
        config: {},
        input: { artifact: out('http', 'artifact') },
        position: { x: 320, y: 120 },
      },
      {
        id: 'map',
        type: 'core.map_fields',
        label: 'Map fields',
        config: { mapping: { name: 'Name', website: 'Website' } },
        input: { records: out('csv', 'records') },
        position: { x: 600, y: 120 },
      },
    ],
    edges: [
      { source: 'http', target: 'csv' },
      { source: 'csv', target: 'map' },
    ],
  },
  {
    id: 'http-json-filter',
    name: 'HTTP + JSON → Filter',
    title: 'HTTP JSON filter',
    runInput: [urlInput('https://example.com/companies.json')],
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Fetch JSON',
        config: { scope: SCOPE },
        input: fromRunUrl('https://example.com/companies.json'),
        position: { x: 40, y: 120 },
      },
      {
        id: 'json',
        type: 'core.parse_json',
        label: 'Parse JSON',
        config: { recordsPath: 'items' },
        input: { artifact: out('http', 'artifact') },
        position: { x: 320, y: 120 },
      },
      {
        id: 'filter',
        type: 'core.filter',
        label: 'Keep active',
        config: { mode: 'all', conditions: [{ path: 'active', op: 'eq', value: true }] },
        input: { records: out('json', 'records') },
        position: { x: 600, y: 120 },
      },
    ],
    edges: [
      { source: 'http', target: 'json' },
      { source: 'json', target: 'filter' },
    ],
  },
  {
    id: 'csv-for-each',
    name: 'CSV → For each row',
    title: 'Fetch each row',
    runInput: [urlInput('https://example.com/pages.csv')],
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Download CSV',
        config: { scope: SCOPE },
        input: fromRunUrl('https://example.com/pages.csv'),
        position: { x: 40, y: 120 },
      },
      {
        id: 'csv',
        type: 'core.parse_csv',
        label: 'Parse CSV',
        config: {},
        input: { artifact: out('http', 'artifact') },
        position: { x: 300, y: 120 },
      },
      {
        id: 'each',
        type: 'core.for_each',
        label: 'Fetch each page',
        config: {
          body: {
            capability: { type: 'core.http_request', version: 1 },
            config: { scope: SCOPE },
            input: { url: { $ref: 'item.url' } },
          },
          concurrency: 2,
        },
        input: { items: out('csv', 'records') },
        position: { x: 560, y: 120 },
      },
    ],
    edges: [
      { source: 'http', target: 'csv' },
      { source: 'csv', target: 'each' },
    ],
  },
];

export interface InstantiatedTemplate {
  title: string;
  nodes: Array<{ id: string; position: { x: number; y: number }; data: CanvasNodeData }>;
  edges: Array<{ id: string; source: string; target: string }>;
}

/** The Start node's data (a real `core.manual_trigger`, run input bound to its payload). */
export function startNodeData(
  capabilities: CanvasCapability[],
  runInput: RunInputRow[] = [],
): CanvasNodeData {
  const cap = capabilities.find((c) => c.type === START_CAPABILITY.type);
  return {
    label: 'Start',
    stage: cap?.stage ?? 'control',
    capabilityType: START_CAPABILITY.type,
    capabilityVersion: cap?.version ?? START_CAPABILITY.version,
    config: {},
    input: structuredClone(START_INPUT),
    runInput: structuredClone(runInput),
  };
}

/** Template → canvas state, Start node first. Stage and version come from the server's capability list. */
export function instantiateTemplate(
  template: CanvasTemplate,
  capabilities: CanvasCapability[],
): InstantiatedTemplate {
  const latest = (type: string) =>
    capabilities.filter((c) => c.type === type).sort((a, b) => b.version - a.version)[0];
  const steps = template.nodes.map((n) => {
    const cap = latest(n.type);
    if (!cap)
      throw new Error(`Template ${template.id} needs capability ${n.type}, which the server does not offer`);
    return {
      id: n.id,
      position: n.position,
      data: {
        label: n.label,
        stage: cap.stage,
        capabilityType: cap.type,
        capabilityVersion: cap.version,
        config: structuredClone(n.config),
        input: structuredClone(n.input),
      },
    };
  });
  const minX = Math.min(...steps.map((s) => s.position.x));
  const y = steps[0]?.position.y ?? 120;
  return {
    title: template.title,
    nodes: [
      { id: START_ID, position: { x: minX - 260, y }, data: startNodeData(capabilities, template.runInput) },
      ...steps,
    ],
    edges: template.edges.map((e) => ({ id: `${e.source}-${e.target}`, ...e })),
  };
}
