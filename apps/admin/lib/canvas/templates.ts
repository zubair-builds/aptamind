import type { CanvasNodeData } from './model';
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
  nodes: TemplateNode[];
  edges: Array<{ source: string; target: string }>;
}

const SCOPE = { allowedHosts: ['example.com'], allowSubdomains: true };
const out = (node: string, path: string) => ({ $ref: `nodes.${node}.output.${path}` });

export const TEMPLATES: CanvasTemplate[] = [
  {
    id: 'http-csv-map',
    name: 'HTTP + CSV → Map fields',
    title: 'HTTP CSV map',
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Download CSV',
        config: { scope: SCOPE },
        input: { url: 'https://example.com/directory.csv' },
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
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Fetch JSON',
        config: { scope: SCOPE },
        input: { url: 'https://example.com/companies.json' },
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
    nodes: [
      {
        id: 'http',
        type: 'core.http_request',
        label: 'Download CSV',
        config: { scope: SCOPE },
        input: { url: 'https://example.com/pages.csv' },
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

/** Template → canvas state. Stage and version come from the server's capability list. */
export function instantiateTemplate(
  template: CanvasTemplate,
  capabilities: CanvasCapability[],
): InstantiatedTemplate {
  const latest = (type: string) =>
    capabilities.filter((c) => c.type === type).sort((a, b) => b.version - a.version)[0];
  return {
    title: template.title,
    nodes: template.nodes.map((n) => {
      const cap = latest(n.type);
      if (!cap)
        throw new Error(
          `Template ${template.id} needs capability ${n.type}, which the server does not offer`,
        );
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
    }),
    edges: template.edges.map((e) => ({ id: `${e.source}-${e.target}`, ...e })),
  };
}
