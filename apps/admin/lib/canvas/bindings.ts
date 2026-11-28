import { labelFor } from './form-schema';
import type { CanvasEdgeLike, CanvasNodeLike } from './model';
import { START_ID, namedRows, type RunInputRow } from './start';
import type { CanvasCapability, JsonSchema } from './types';

/**
 * Input bindings: how data moves between steps. Edges only order steps; a step's `input` template is
 * the only data path. Each input property has one binding: not set, a literal, or a `{ "$ref": … }`
 * to run input, an upstream step's output, or (inside a For Each body) the current item. Pure logic;
 * the server's validate endpoint stays the authority on whether a template is right.
 */

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface RefTemplate {
  $ref: string;
  default?: unknown;
}

/** `{ $ref, default? }` and nothing else: the shape the runtime substitutes. */
export function isRefTemplate(v: unknown): v is RefTemplate {
  return (
    isRecord(v) && typeof v.$ref === 'string' && Object.keys(v).every((k) => k === '$ref' || k === 'default')
  );
}

export type Binding =
  { kind: 'unbound' } | { kind: 'literal'; value: unknown } | { kind: 'ref'; ref: string; default?: unknown };

/** The binding of one input property in a node's input template. */
export function bindingOf(input: unknown, name: string): Binding {
  if (!isRecord(input) || isRefTemplate(input)) return { kind: 'unbound' };
  const v = input[name];
  if (v === undefined) return { kind: 'unbound' };
  if (isRefTemplate(v))
    return { kind: 'ref', ref: v.$ref, ...(v.default !== undefined ? { default: v.default } : {}) };
  return { kind: 'literal', value: v };
}

/** The input template with one property bound (or cleared). Other properties are kept. */
export function withBinding(input: unknown, name: string, binding: Binding): Json {
  const next: Json = isRecord(input) && !isRefTemplate(input) ? { ...input } : {};
  if (binding.kind === 'unbound' || (binding.kind === 'literal' && binding.value === undefined))
    delete next[name];
  else if (binding.kind === 'literal') next[name] = binding.value;
  else
    next[name] = {
      $ref: binding.ref,
      ...(binding.default !== undefined ? { default: binding.default } : {}),
    };
  return next;
}

// ---- Input properties of a capability ------------------------------------------------------------

export type FieldKind = 'string' | 'number' | 'boolean' | 'json';

export interface InputField {
  name: string;
  label: string;
  /** Required in every alternative of the schema. */
  required: boolean;
  kind: FieldKind;
  description?: string;
}

const armsOf = (schema: JsonSchema): JsonSchema[] => {
  const union = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  return Array.isArray(union) ? union.filter(isRecord) : [schema];
};

const kindOf = (s: JsonSchema | undefined): FieldKind => {
  if (!s || Array.isArray(s.type)) return 'json';
  if (Array.isArray(s.enum) && s.enum.every((v) => typeof v === 'string')) return 'string';
  if (s.type === 'string') return 'string';
  if (s.type === 'number' || s.type === 'integer') return 'number';
  if (s.type === 'boolean') return 'boolean';
  return 'json';
};

/**
 * The input properties of a capability. A schema with alternatives (Parse CSV takes an `artifact` or
 * `text`) lists the properties of all of them, and none of those is required on its own.
 */
export function inputFields(schema: JsonSchema | undefined): { fields: InputField[]; alternatives: boolean } {
  if (!schema) return { fields: [], alternatives: false };
  const arms = armsOf(schema);
  const props = new Map<string, JsonSchema>();
  for (const arm of arms)
    for (const [name, s] of Object.entries(
      isRecord(arm.properties) ? (arm.properties as Record<string, JsonSchema>) : {},
    ))
      if (!props.has(name)) props.set(name, s);
  const requiredEverywhere = (name: string) =>
    arms.every((a) => Array.isArray(a.required) && (a.required as unknown[]).includes(name));
  return {
    fields: [...props].map(([name, s]) => ({
      name,
      label: labelFor(name),
      required: requiredEverywhere(name),
      kind: kindOf(s),
      ...(typeof s.description === 'string' ? { description: s.description } : {}),
    })),
    alternatives: arms.length > 1,
  };
}

// ---- Output properties (what can be bound from) --------------------------------------------------

export interface OutputPath {
  /** Dotted path inside the output, e.g. `records` or `artifact.key`. */
  path: string;
  /** May be absent from the output. */
  optional: boolean;
}

/** Output paths of a capability, two levels deep. Array items are not descended. */
export function outputPaths(schema: JsonSchema | undefined, maxDepth = 2): OutputPath[] {
  const out: OutputPath[] = [];
  const walk = (s: JsonSchema | undefined, prefix: string, parentOptional: boolean, depth: number) => {
    if (!s) return;
    const arms = armsOf(s);
    const unionOptional = arms.length > 1;
    const seen = new Set<string>();
    for (const arm of arms) {
      const props = isRecord(arm.properties) ? (arm.properties as Record<string, JsonSchema>) : {};
      const required = Array.isArray(arm.required) ? (arm.required as string[]) : [];
      for (const [name, child] of Object.entries(props)) {
        const path = prefix ? `${prefix}.${name}` : name;
        if (seen.has(path)) continue;
        seen.add(path);
        const optional = parentOptional || unionOptional || !required.includes(name);
        out.push({ path, optional });
        if (depth < maxDepth) walk(child, path, optional, depth + 1);
      }
    }
  };
  walk(schema, '', false, 1);
  return out;
}

// ---- Sources: what a binding can point at --------------------------------------------------------

export interface BindingSource {
  ref: string;
  /** The property, e.g. `records`. */
  label: string;
  /** The step (or "Run input", "Each item") the property belongs to. */
  group: string;
  optional: boolean;
  /** Rarely wanted (the inside of an artifact): kept out of the picker until asked for. */
  detail?: boolean;
}

/** The text of a source in a picker: it says where the value comes from even when the list is closed. */
export const sourceText = (x: BindingSource): string =>
  `${x.group}: ${x.label}${x.optional ? ' (may be missing)' : ''}`;

/** The fields inside an artifact (`artifact.key`, `artifact.sizeBytes`, …) are noise next to `artifact`. */
const isDetailPath = (path: string): boolean => /^artifact\./.test(path);

/** Steps that lead into `nodeId`, through any number of connections. The step itself is not included. */
export function ancestorsOf(nodeId: string, edges: CanvasEdgeLike[]): Set<string> {
  const incoming = new Map<string, string[]>();
  for (const e of edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const out = new Set<string>();
  const stack = [...(incoming.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id) || id === nodeId) continue;
    out.add(id);
    stack.push(...(incoming.get(id) ?? []));
  }
  return out;
}

const capabilityFor = (node: CanvasNodeLike, capabilities: CanvasCapability[]) =>
  capabilities.find(
    (c) => c.type === node.data.capabilityType && c.version === node.data.capabilityVersion,
  ) ?? capabilities.find((c) => c.type === node.data.capabilityType);

/**
 * Sources from steps: only steps upstream of `nodeId` (connected into it). The Start node is not a
 * step source: run input is bound directly with `run.input.<name>`.
 */
export function stepSources(
  nodeId: string,
  nodes: CanvasNodeLike[],
  edges: CanvasEdgeLike[],
  capabilities: CanvasCapability[],
): BindingSource[] {
  const up = ancestorsOf(nodeId, edges);
  const out: BindingSource[] = [];
  for (const n of nodes) {
    if (n.id === START_ID || !up.has(n.id)) continue;
    const cap = capabilityFor(n, capabilities);
    for (const p of outputPaths(cap?.outputSchema))
      out.push({
        ref: `nodes.${n.id}.output.${p.path}`,
        label: p.path,
        group: n.data.label || n.id,
        optional: p.optional,
        ...(isDetailPath(p.path) ? { detail: true } : {}),
      });
  }
  return out;
}

export function runInputSources(rows: readonly RunInputRow[] | undefined): BindingSource[] {
  return namedRows(rows).map((r) => ({
    ref: `run.input.${r.name}`,
    label: r.name,
    group: 'Run input',
    optional: !r.required,
  }));
}

/** Inside a For Each body: the current item and its position. A field of the item is a custom reference (`item.<field>`). */
export const ITEM_SOURCES: BindingSource[] = [
  { ref: 'item', label: 'The whole item', group: 'Each item', optional: false },
  { ref: 'itemIndex', label: 'Position of the item (starts at 0)', group: 'Each item', optional: false },
];

// ---- Auto-wire -----------------------------------------------------------------------------------

/** `url` is never bound automatically: two HTTP steps rarely want the same address. */
const NEVER_AUTO = new Set(['url']);

const ONE_OF_CONTENT = new Set(['artifact', 'text']);

/**
 * Steps that read a document (Parse CSV, Parse JSON) declare `artifact` and `text` as optional
 * properties and require one of them at run time, which the JSON Schema cannot say. Treated as two
 * alternatives, `artifact` first.
 */
function contentArms(schema: JsonSchema): JsonSchema[] | undefined {
  if (armsOf(schema).length !== 1 || (Array.isArray(schema.required) && schema.required.length > 0))
    return undefined;
  const props = isRecord(schema.properties) ? schema.properties : {};
  if (!('artifact' in props) || !('text' in props)) return undefined;
  return [
    { type: 'object', properties: { artifact: props.artifact }, required: ['artifact'] } as JsonSchema,
    { type: 'object', properties: { text: props.text }, required: ['text'] } as JsonSchema,
  ];
}

/**
 * Fill still-unbound required inputs of `node` from its upstream steps. A key is bound only when
 * exactly one output property has the same name (looking at the steps connected straight in first,
 * then at the rest of the upstream), plus the rule `items` ⇐ `records`. When the
 * capability takes alternatives (`artifact` or `text`) the first alternative that can be wired
 * completely is used. Existing bindings are never changed. Returns the same value when nothing changed.
 */
export function autoWireInput(
  node: CanvasNodeLike,
  nodes: CanvasNodeLike[],
  edges: CanvasEdgeLike[],
  capabilities: CanvasCapability[],
): unknown {
  const current = node.data.input;
  if (isRefTemplate(current)) return current;
  const cap = capabilityFor(node, capabilities);
  if (!cap) return current;
  const up = ancestorsOf(node.id, edges);
  const directIds = new Set(edges.filter((e) => e.target === node.id).map((e) => e.source));
  const upstream = nodes.filter((n) => n.id !== START_ID && up.has(n.id));
  const paths = upstream.map((n) => ({
    id: n.id,
    paths: new Map(
      outputPaths(capabilityFor(n, capabilities)?.outputSchema).map((p) => [p.path, p.optional]),
    ),
  }));
  const candidate = (key: string): string | undefined => {
    if (NEVER_AUTO.has(key)) return undefined;
    const want = key === 'items' ? 'records' : key;
    // The step(s) connected straight in come first (in a chain, the nearest one is meant); only when
    // none of them has the property is the whole upstream searched.
    // An output that may be absent is not wired by guesswork (the server would warn about it), except the
    // body of a download: `artifact` or `text` is what the step is for, and the note stays visible.
    const usable = (p: { paths: Map<string, boolean> }) =>
      p.paths.has(want) && (!p.paths.get(want) || ONE_OF_CONTENT.has(key));
    const direct = paths.filter((p) => directIds.has(p.id) && usable(p));
    const hits = direct.length > 0 ? direct : paths.filter(usable);
    return hits.length === 1 ? `nodes.${hits[0]!.id}.output.${want}` : undefined;
  };
  const template: Json = isRecord(current) ? current : {};
  const arms = contentArms(cap.inputSchema) ?? armsOf(cap.inputSchema);
  const needed = (arm: JsonSchema): string[] =>
    (Array.isArray(arm.required) ? (arm.required as string[]) : []).filter((k) => !(k in template));

  if (arms.length === 1) {
    const plan: Json = {};
    for (const key of needed(arms[0]!)) {
      const ref = candidate(key);
      if (ref) plan[key] = { $ref: ref };
    }
    return Object.keys(plan).length === 0 ? current : { ...template, ...plan };
  }
  for (const arm of arms) {
    const keys = needed(arm);
    if (keys.length === 0) return current; // an alternative is already complete
    const plan: Json = {};
    for (const key of keys) {
      const ref = candidate(key);
      if (!ref) break;
      plan[key] = { $ref: ref };
    }
    if (Object.keys(plan).length === keys.length) return { ...template, ...plan };
  }
  return current;
}

/** The nodes with `target`'s input auto-wired (after a connection was made). */
export function autoWireNode<N extends CanvasNodeLike>(
  targetId: string,
  nodes: N[],
  edges: CanvasEdgeLike[],
  capabilities: CanvasCapability[],
): N[] {
  const target = nodes.find((n) => n.id === targetId);
  if (!target || target.id === START_ID) return nodes;
  const input = autoWireInput(target, nodes, edges, capabilities);
  if (input === target.data.input) return nodes;
  return nodes.map((n) => (n.id === targetId ? { ...n, data: { ...n.data, input } } : n));
}

// ---- Stale bindings ------------------------------------------------------------------------------

const REF_NODE = /^nodes\.([^.]+)\./;

/** The template without refs to steps outside `valid`; `changed` tells whether anything was removed. */
export function dropStaleRefs(template: unknown, valid: Set<string>): { value: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (isRefTemplate(v)) {
      const id = REF_NODE.exec(v.$ref)?.[1];
      if (id !== undefined && !valid.has(id)) {
        changed = true;
        return undefined;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== undefined);
    if (isRecord(v)) {
      const out: Json = {};
      for (const [k, x] of Object.entries(v)) {
        const w = walk(x);
        if (w !== undefined) out[k] = w;
      }
      return out;
    }
    return v;
  };
  const value = walk(template);
  return { value: changed ? (value ?? {}) : template, changed };
}

/**
 * After connections or steps were removed: take out bindings that point at a step that is no longer
 * upstream (they could only fail), then wire the freed inputs again. Returns the same array when
 * nothing needed to change.
 */
export function reconcileBindings<N extends CanvasNodeLike>(
  nodes: N[],
  edges: CanvasEdgeLike[],
  capabilities: CanvasCapability[],
): N[] {
  let result = nodes;
  for (const n of nodes) {
    if (n.id === START_ID) continue;
    const valid = ancestorsOf(n.id, edges);
    const { value, changed } = dropStaleRefs(n.data.input, valid);
    // A For Each body reads from the same upstream: its per-item input can hold step references too.
    const body = isRecord(n.data.config?.body) ? n.data.config.body : undefined;
    const bodyDrop = body ? dropStaleRefs(body.input, valid) : undefined;
    if (!changed && !bodyDrop?.changed) continue;
    let next = n;
    if (changed) {
      const dropped = { ...n, data: { ...n.data, input: value } } as N;
      next = {
        ...dropped,
        data: { ...dropped.data, input: autoWireInput(dropped, nodes, edges, capabilities) },
      } as N;
    }
    if (bodyDrop?.changed)
      next = {
        ...next,
        data: { ...next.data, config: { ...next.data.config, body: { ...body, input: bodyDrop.value } } },
      } as N;
    result = result.map((x) => (x.id === n.id ? next : x));
  }
  return result;
}
