import { z } from 'zod';
import { workflowSpecSchema, type ParsedWorkflowSpec } from '@aptamind/workflow-sdk';
import { validateWorkflowSpec, WorkflowValidationError, type CapabilityRegistry } from '@aptamind/workflows';
import { MAX_CANVAS_NODES, scanSpec } from './canvas-policy';

/**
 * Dry-run validation for canvas-authored specs: the policy scan (canvas-policy.ts), the runtime's own
 * static checks (`validateWorkflowSpec`) mapped to per-node issues, and a wiring lint the runtime does
 * not do. It lives in the admin composition layer: it reads the zod schemas of the registered
 * capabilities and never changes the runtime. Same function backs `POST /api/workflows/validate`
 * and the issues returned by `POST /api/workflows`.
 */

export interface CanvasIssue {
  nodeId?: string;
  /** Dotted path into the submitted spec, e.g. `nodes.2.input.url`. */
  path: string;
  message: string;
  level: 'error' | 'warn';
  code: string;
}

export interface CanvasValidation {
  ok: boolean;
  issues: CanvasIssue[];
  /** The parsed spec, when it parsed (even if it has issues). */
  spec?: ParsedWorkflowSpec;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- JSON Schema helpers (zod -> JSON Schema, cached per schema object) -------------------------

const schemaCache = new WeakMap<object, Map<string, Json | undefined>>();
function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): Json | undefined {
  let byIo = schemaCache.get(schema);
  if (!byIo) schemaCache.set(schema, (byIo = new Map()));
  if (!byIo.has(io)) {
    try {
      const js = z.toJSONSchema(schema, { unrepresentable: 'any', io }) as unknown;
      byIo.set(io, isRecord(js) ? js : undefined);
    } catch {
      byIo.set(io, undefined);
    }
  }
  return byIo.get(io);
}

type PathResult = 'ok' | 'optional' | 'missing';

/** Does `segments` resolve in the JSON Schema? `optional` when it resolves but may be absent. */
function resolvePath(schema: unknown, segments: string[]): PathResult {
  if (segments.length === 0) return 'ok';
  if (!isRecord(schema)) return 'ok'; // `true`, or unknown shape: cannot prove it wrong
  const union = [schema.anyOf, schema.oneOf].find(Array.isArray) as unknown[] | undefined;
  if (union) {
    const results = union.map((arm) => resolvePath(arm, segments));
    return results.includes('ok') ? 'ok' : results.includes('optional') ? 'optional' : 'missing';
  }
  if (Array.isArray(schema.allOf)) {
    const results = schema.allOf.map((arm) => resolvePath(arm, segments));
    if (results.includes('ok')) return 'ok';
    return results.includes('optional') ? 'optional' : 'missing';
  }
  if (typeof schema.$ref === 'string') return 'ok'; // recursive definition: not followed
  const [head, ...rest] = segments as [string, ...string[]];
  const props = isRecord(schema.properties) ? schema.properties : undefined;
  if (props && head in props) {
    const required = Array.isArray(schema.required) && schema.required.includes(head);
    const inner = resolvePath(props[head], rest);
    return inner === 'ok' && !required ? 'optional' : inner;
  }
  const extra = schema.additionalProperties;
  if (extra !== undefined && extra !== false) return resolvePath(extra === true ? {} : extra, rest); // a record accepts any key
  if (schema.items !== undefined && /^\d+$/.test(head)) return resolvePath(schema.items, rest);
  const t = schema.type;
  if (props || t === 'array' || (typeof t === 'string' && t !== 'object') || extra === false)
    return 'missing';
  return 'ok'; // an object or any-shaped schema with no declared keys
}

// ---- Helpers -----------------------------------------------------------------------------------

function ancestorsOf(nodeId: string, spec: ParsedWorkflowSpec): Set<string> {
  const preds = new Map<string, string[]>();
  for (const e of spec.edges) preds.set(e.to, [...(preds.get(e.to) ?? []), e.from]);
  const out = new Set<string>();
  const stack = [...(preds.get(nodeId) ?? [])];
  while (stack.length) {
    const n = stack.pop() as string;
    if (out.has(n)) continue;
    out.add(n);
    stack.push(...(preds.get(n) ?? []));
  }
  return out;
}

/** Every `{ $ref }` leaf in a template, with its path inside the template. */
function collectRefs(
  template: unknown,
  base: string,
): Array<{ ref: string; path: string; hasDefault: boolean }> {
  const out: Array<{ ref: string; path: string; hasDefault: boolean }> = [];
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}.${i}`));
    if (!isRecord(v)) return;
    if (typeof v.$ref === 'string') {
      out.push({ ref: v.$ref, path: `${path}.$ref`, hasDefault: 'default' in v });
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(template, base);
  return out;
}

// ---- The validation --------------------------------------------------------------------------

export function validateCanvasSpec(registry: CapabilityRegistry, body: unknown): CanvasValidation {
  const issues: CanvasIssue[] = [];
  const parsed = workflowSpecSchema.safeParse(body);
  if (!parsed.success) {
    const nodes = isRecord(body) && Array.isArray(body.nodes) ? body.nodes : [];
    for (const i of parsed.error.issues.slice(0, 50)) {
      const idx = i.path[0] === 'nodes' && typeof i.path[1] === 'number' ? i.path[1] : undefined;
      const nodeId =
        idx !== undefined && isRecord(nodes[idx]) && typeof nodes[idx].id === 'string'
          ? nodes[idx].id
          : undefined;
      issues.push({
        ...(nodeId ? { nodeId } : {}),
        path: i.path.join('.') || '(root)',
        message: i.message,
        level: 'error',
        code: 'invalid_spec',
      });
    }
    return { ok: false, issues };
  }
  const spec = parsed.data;
  if (spec.nodes.length > MAX_CANVAS_NODES)
    return {
      ok: false,
      spec,
      issues: [
        {
          path: 'nodes',
          level: 'error',
          code: 'too_many_nodes',
          message: `A canvas workflow may have at most ${MAX_CANVAS_NODES} nodes`,
        },
      ],
    };
  const nodeIndex = new Map(spec.nodes.map((n, i) => [n.id, i] as const));
  const add = (level: CanvasIssue['level'], code: string, path: string, message: string, nodeId?: string) =>
    issues.push({ ...(nodeId ? { nodeId } : {}), path, message, level, code });

  issues.push(...scanSpec(spec));

  // Unknown capabilities and per-node config (structured; the runtime check below covers the rest).
  const known = new Set<string>();
  for (const [i, node] of spec.nodes.entries()) {
    if (!registry.has(node.capability)) {
      add(
        'error',
        'unknown_capability',
        `nodes.${i}.capability`,
        `Unknown step type ${node.capability.type}@${node.capability.version}`,
        node.id,
      );
      continue;
    }
    known.add(node.id);
    const def = registry.get(node.capability);
    const cfg = def.configSchema.safeParse(node.config ?? {});
    if (!cfg.success)
      for (const e of cfg.error.issues.slice(0, 5))
        add('error', 'invalid_config', ['nodes', i, 'config', ...e.path].join('.'), e.message, node.id);
  }

  // The runtime's own static checks (duplicate ids, edges, cycles, $ref roots and ancestry).
  try {
    validateWorkflowSpec(spec, registry);
  } catch (err) {
    if (!(err instanceof WorkflowValidationError)) throw err;
    for (const msg of err.issues) {
      if (/^node "[^"]+" config /.test(msg) || /is not registered$/.test(msg)) continue; // reported above
      const nodeId = /^(?:node|duplicate node id|self-loop on) "([^"]+)"/.exec(msg)?.[1];
      const idx = nodeId ? nodeIndex.get(nodeId) : undefined;
      add(
        'error',
        'invalid_graph',
        idx !== undefined ? `nodes.${idx}` : 'edges',
        msg,
        nodeId && idx !== undefined ? nodeId : undefined,
      );
    }
  }

  lintWiring(spec, registry, known, add);
  return { ok: !issues.some((i) => i.level === 'error'), issues, spec };
}

type Add = (
  level: CanvasIssue['level'],
  code: string,
  path: string,
  message: string,
  nodeId?: string,
) => void;

function lintWiring(
  spec: ParsedWorkflowSpec,
  registry: CapabilityRegistry,
  known: Set<string>,
  add: Add,
): void {
  const byId = new Map(spec.nodes.map((n) => [n.id, n] as const));
  const inputProps = isRecord(spec.inputSchema?.properties) ? spec.inputSchema.properties : undefined;

  /** Check one `$ref` against the run input schema or an upstream node's output schema. */
  const checkRef = (
    node: { id: string },
    ref: { ref: string; path: string; hasDefault: boolean },
    scope: { allowItem: boolean; ancestors: Set<string> },
  ): void => {
    const parts = ref.ref.split('.');
    const root = parts[0];
    if (root === 'item' || root === 'itemIndex') {
      if (!scope.allowItem)
        add(
          'error',
          'item_outside_for_each',
          ref.path,
          `"${ref.ref}" only works inside a for-each body`,
          node.id,
        );
      return;
    }
    if (root === 'run' && parts[1] === 'input' && inputProps && parts[2] && !(parts[2] in inputProps))
      add(
        'warn',
        'unknown_run_input',
        ref.path,
        `Run input has no "${parts[2]}" property in the workflow inputSchema`,
        node.id,
      );
    if (root !== 'nodes') return;
    const [, upId, sub, ...tail] = parts;
    if (!upId || sub !== 'output') {
      add(
        'error',
        'bad_ref',
        ref.path,
        `Unsupported ref "${ref.ref}"; expected nodes.<id>.output[.path]`,
        node.id,
      );
      return;
    }
    if (!byId.has(upId)) {
      add('error', 'unknown_node_ref', ref.path, `References unknown node "${upId}"`, node.id);
      return;
    }
    if (!scope.ancestors.has(upId)) {
      add(
        'error',
        'not_upstream',
        ref.path,
        `References "${upId}" which is not upstream; connect it with an edge`,
        node.id,
      );
      return;
    }
    if (!known.has(upId)) return;
    const up = byId.get(upId);
    if (!up) return;
    const outSchema = jsonSchema(registry.get(up.capability).outputSchema, 'output');
    const result = resolvePath(outSchema, tail);
    if (result === 'missing')
      add(
        'error',
        'bad_output_path',
        ref.path,
        `"${ref.ref}" does not exist in the output of ${up.capability.type}`,
        node.id,
      );
    else if (result === 'optional' && !ref.hasDefault)
      add(
        'warn',
        'optional_output_path',
        ref.path,
        `"${ref.ref}" may be absent from the output of ${up.capability.type}; add a default or check it`,
        node.id,
      );
  };

  /** Input template against a capability's input schema: required keys bound, unknown keys flagged. */
  const checkInput = (
    node: { id: string },
    type: { type: string; version: number },
    input: unknown,
    path: string,
    absentOk: boolean,
  ): void => {
    if (!registry.has(type)) return;
    if (input === undefined && absentOk) return;
    if (isRecord(input) && typeof input.$ref === 'string') return; // whole input bound to a ref
    const schema = jsonSchema(registry.get(type).inputSchema, 'input');
    if (!schema || schema.anyOf || schema.oneOf || schema.allOf) return;
    const supplied = isRecord(input) ? input : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((k): k is string => typeof k === 'string')
      : [];
    for (const key of required)
      if (!(key in supplied))
        add(
          'error',
          'missing_input',
          `${path}.${key}`,
          `Required input "${key}" of ${type.type} is not bound`,
          node.id,
        );
    if (
      isRecord(schema.properties) &&
      (schema.additionalProperties === undefined || schema.additionalProperties === false)
    )
      for (const key of Object.keys(supplied))
        if (!(key in (schema.properties as Json)))
          add(
            'warn',
            'unknown_input_key',
            `${path}.${key}`,
            `${type.type} has no input "${key}"; it will be ignored`,
            node.id,
          );
  };

  /** Config keys the capability schema does not declare are stripped silently at parse. */
  const checkConfigKeys = (
    node: { id: string },
    type: { type: string; version: number },
    config: unknown,
    path: string,
  ): void => {
    if (!registry.has(type) || !isRecord(config)) return;
    const schema = jsonSchema(registry.get(type).configSchema, 'input');
    if (!schema || !isRecord(schema.properties) || schema.anyOf || schema.oneOf) return;
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) return;
    for (const key of Object.keys(config))
      if (!(key in (schema.properties as Json)))
        add(
          'warn',
          'unknown_config_key',
          `${path}.${key}`,
          `${type.type} has no setting "${key}"; it will be ignored`,
          node.id,
        );
  };

  /** A for_each body capability must exist in the registry, at every nesting level. */
  const checkBodyRegistered = (nodeId: string, body: Json, bodyPath: string, depth: number): void => {
    const cap = isRecord(body.capability) ? body.capability : undefined;
    if (!cap || typeof cap.type !== 'string' || typeof cap.version !== 'number') return;
    if (!registry.has({ type: cap.type, version: cap.version })) {
      add(
        'error',
        'unknown_capability',
        `${bodyPath}.capability`,
        `Unknown step type ${cap.type}@${cap.version}`,
        nodeId,
      );
      return;
    }
    if (cap.type === 'core.for_each' && depth < 8 && isRecord(body.config) && isRecord(body.config.body))
      checkBodyRegistered(nodeId, body.config.body, `${bodyPath}.config.body`, depth + 1);
  };

  const outgoing = new Map<string, typeof spec.edges>();
  for (const e of spec.edges) outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e]);

  for (const [i, node] of spec.nodes.entries()) {
    if (!known.has(node.id)) continue;
    const base = `nodes.${i}`;
    const ancestors = ancestorsOf(node.id, spec);
    checkConfigKeys(node, node.capability, node.config, `${base}.config`);
    checkInput(node, node.capability, node.input, `${base}.input`, false);
    for (const r of collectRefs(node.input, `${base}.input`))
      checkRef(node, r, { allowItem: false, ancestors });

    // `core.for_each` bodies are not checked by the runtime's static validation: do it here.
    if (node.capability.type === 'core.for_each' && isRecord(node.config) && isRecord(node.config.body)) {
      const body = node.config.body;
      const bodyPath = `${base}.config.body`;
      for (const r of collectRefs(body.input, `${bodyPath}.input`))
        checkRef(node, r, { allowItem: true, ancestors });
      const cap = isRecord(body.capability) ? body.capability : undefined;
      if (cap && typeof cap.type === 'string' && typeof cap.version === 'number') {
        const bodyCap = { type: cap.type, version: cap.version };
        checkBodyRegistered(node.id, body, bodyPath, 0);
        if (registry.has(bodyCap)) {
          const parsed = registry.get(bodyCap).configSchema.safeParse(body.config ?? {});
          if (!parsed.success)
            for (const e of parsed.error.issues.slice(0, 5))
              add(
                'error',
                'invalid_config',
                [...bodyPath.split('.'), 'config', ...e.path].join('.'),
                e.message,
                node.id,
              );
          checkConfigKeys(node, bodyCap, body.config, `${bodyPath}.config`);
          checkInput(node, bodyCap, body.input, `${bodyPath}.input`, true);
        }
      }
    }

    // Branch edges: only `core.if` / `core.switch` emit a `branch`.
    const edges = outgoing.get(node.id) ?? [];
    const branching = node.capability.type === 'core.if' || node.capability.type === 'core.switch';
    for (const e of edges) {
      if (!e.when) continue;
      const ei = spec.edges.indexOf(e);
      if (!branching) {
        add(
          'error',
          'when_on_non_branch',
          `edges.${ei}.when`,
          `Edge from "${node.id}" has a branch condition but ${node.capability.type} does not branch`,
          node.id,
        );
        continue;
      }
      const valid = new Set<string>(['true', 'false']);
      if (node.capability.type === 'core.switch') {
        valid.clear();
        const cfg = isRecord(node.config) ? node.config : {};
        for (const c of Array.isArray(cfg.cases) ? cfg.cases : [])
          if (isRecord(c) && typeof c.branch === 'string') valid.add(c.branch);
        valid.add(typeof cfg.defaultBranch === 'string' ? cfg.defaultBranch : 'default');
      }
      if (!valid.has(e.when.branch))
        add(
          'error',
          'unknown_branch',
          `edges.${ei}.when.branch`,
          `"${e.when.branch}" is not a branch of "${node.id}" (${[...valid].join(', ')})`,
          node.id,
        );
    }
    if (branching && edges.length > 0 && edges.some((e) => !e.when))
      add(
        'warn',
        'branch_without_when',
        base,
        `"${node.id}" branches but some outgoing edges have no branch condition and will always run`,
        node.id,
      );
  }

  const sinks = spec.nodes.filter((n) => !outgoing.has(n.id));
  if (!spec.outputNode && sinks.length > 1)
    add(
      'warn',
      'ambiguous_output',
      'outputNode',
      `The workflow has ${sinks.length} end nodes (${sinks.map((s) => s.id).join(', ')}); set outputNode or the run output will be empty`,
    );
}
