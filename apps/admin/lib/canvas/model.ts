import type { CanvasIssue, CanvasStage } from './types';

/** What a canvas node carries. `config` and `input` are emitted into the spec as they are. */
export interface CanvasNodeData {
  label: string;
  stage: CanvasStage;
  capabilityType: string;
  capabilityVersion: number;
  config: Record<string, unknown>;
  /** Node input template (`{ "$ref": "nodes.<id>.output.<path>" }` leaves). Edited as raw JSON. */
  input?: unknown;
  [key: string]: unknown;
}

export interface CanvasNodeLike {
  id: string;
  data: CanvasNodeData;
}
export interface CanvasEdgeLike {
  source: string;
  target: string;
}

export interface CanvasSpec {
  key: string;
  title: string;
  description: string;
  nodes: Array<{
    id: string;
    title: string;
    capability: { type: string; version: number };
    config: Record<string, unknown>;
    input: unknown;
  }>;
  edges: Array<{ from: string; to: string }>;
}

export const DEFAULT_TITLE = 'New canvas workflow';
export const CANVAS_KEY_PREFIX = 'canvas.';

/** `canvas.<slug of the title>`; the server only accepts `canvas.*` keys (ADR-0024). */
export function workflowKey(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    // The registry accepts keys up to 128 characters.
    .slice(0, 120)
    .replace(/\.+$/, '');
  return `${CANVAS_KEY_PREFIX}${slug || 'workflow'}`;
}

/** Drop `undefined` leaves so the spec never carries stray or empty keys. */
export function pruneUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(pruneUndefined) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = pruneUndefined(v);
    return out as T;
  }
  return value;
}

/**
 * The WorkflowSpec the canvas registers: the real capability config of each node (no source
 * descriptor), its input template and the edges as ordering.
 */
export function buildSpec(title: string, nodes: CanvasNodeLike[], edges: CanvasEdgeLike[]): CanvasSpec {
  return {
    key: workflowKey(title),
    title,
    description: 'Created on the workflow canvas.',
    nodes: nodes.map((n) => ({
      id: n.id,
      title: n.data.label,
      capability: { type: n.data.capabilityType, version: n.data.capabilityVersion },
      config: pruneUndefined(n.data.config ?? {}),
      input: pruneUndefined(n.data.input ?? {}),
    })),
    edges: edges.map((e) => ({ from: e.source, to: e.target })),
  };
}

/** Stable text of a spec: what "the graph changed" means. */
export function specSignature(spec: CanvasSpec): string {
  return JSON.stringify(spec);
}

export interface Banner {
  /** `specSignature` of the graph the message was about. */
  signature: string;
  tone: 'success' | 'error';
  message: string;
}

/** A banner describes one version of the graph: any edit hides it. */
export function visibleBanner(banner: Banner | null, currentSignature: string): Banner | null {
  return banner && banner.signature === currentSignature ? banner : null;
}

export const issuesForNode = (issues: CanvasIssue[], nodeId: string): CanvasIssue[] =>
  issues.filter((i) => i.nodeId === nodeId);

export const issuesWithoutNode = (issues: CanvasIssue[], nodeIds: Set<string>): CanvasIssue[] =>
  issues.filter((i) => !i.nodeId || !nodeIds.has(i.nodeId));

/** `nodes.2.config.mapping.name` → `config.mapping.name` (path inside the node), else undefined. */
export function pathInNode(path: string): string | undefined {
  const m = /^nodes\.\d+\.(.+)$/.exec(path);
  return m?.[1];
}

/** Issues of a node whose path lies at or below `prefix` (inside the node, e.g. `config.mapping`). */
export function issuesAt(issues: CanvasIssue[], prefix: string): CanvasIssue[] {
  return issues.filter((i) => {
    const p = pathInNode(i.path);
    return p !== undefined && (p === prefix || p.startsWith(`${prefix}.`));
  });
}

export function countByLevel(issues: CanvasIssue[]): { errors: number; warnings: number } {
  return {
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };
}
