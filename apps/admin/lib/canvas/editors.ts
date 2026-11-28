/** Pure logic behind the hand-built editors (Map Fields mapping, conditions, For Each body). */

// ---- Map Fields: `config.mapping` is { target: "source.path" | { path, transforms, default } } ----

export const TRANSFORMS = [
  'trim',
  'lower',
  'upper',
  'number',
  'boolean',
  'null_if_empty',
  'collapse_whitespace',
] as const;
export type Transform = (typeof TRANSFORMS)[number];

export const TRANSFORM_LABELS: Record<Transform, string> = {
  trim: 'Trim',
  lower: 'Lowercase',
  upper: 'Uppercase',
  number: 'To number',
  boolean: 'To yes/no',
  null_if_empty: 'Empty → null',
  collapse_whitespace: 'Collapse spaces',
};

export interface MappingRow {
  target: string;
  path: string;
  transforms: Transform[];
  /** Used when the source value is missing; undefined = no default. */
  default?: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isTransform = (v: unknown): v is Transform => (TRANSFORMS as readonly unknown[]).includes(v);

export function mappingToRows(value: unknown): MappingRow[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([target, spec]) => {
    if (typeof spec === 'string') return { target, path: spec, transforms: [] };
    const o = isRecord(spec) ? spec : {};
    return {
      target,
      path: typeof o.path === 'string' ? o.path : '',
      transforms: Array.isArray(o.transforms) ? o.transforms.filter(isTransform) : [],
      ...(o.default !== undefined ? { default: o.default } : {}),
    };
  });
}

/** Rows → mapping. A plain source path stays a string; transforms or a default make it an object. Rows without a target are dropped; the last row wins a duplicate target. */
export function rowsToMapping(rows: MappingRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    const target = r.target.trim();
    if (!target) continue;
    out[target] =
      r.transforms.length === 0 && r.default === undefined
        ? r.path
        : {
            path: r.path,
            transforms: r.transforms,
            ...(r.default !== undefined ? { default: r.default } : {}),
          };
  }
  return out;
}

/** Targets used by more than one row (the second would silently replace the first). */
export function duplicateTargets(rows: MappingRow[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const r of rows) {
    const t = r.target.trim();
    if (!t) continue;
    if (seen.has(t)) dup.add(t);
    seen.add(t);
  }
  return [...dup];
}

// ---- Conditions (core.filter, core.if, core.switch cases) ----

export const CONDITION_OPS = [
  'eq',
  'neq',
  'in',
  'nin',
  'exists',
  'not_exists',
  'contains',
  'starts_with',
  'gt',
  'gte',
  'lt',
  'lte',
  'empty',
  'not_empty',
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export const CONDITION_LABELS: Record<ConditionOp, string> = {
  eq: 'equals',
  neq: 'does not equal',
  in: 'is one of',
  nin: 'is not one of',
  exists: 'exists',
  not_exists: 'does not exist',
  contains: 'contains',
  starts_with: 'starts with',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  empty: 'is empty',
  not_empty: 'is not empty',
};

export interface Condition {
  path: string;
  op: ConditionOp;
  value?: unknown;
}

export function opNeedsValue(op: ConditionOp): boolean {
  return !['exists', 'not_exists', 'empty', 'not_empty'].includes(op);
}

export type ValueKind = 'text' | 'number' | 'boolean' | 'json';

/** How a row's value is entered: fixed by the operator, except eq/neq which take text, a number or yes/no. */
export function valueKindsFor(op: ConditionOp): ValueKind[] {
  if (op === 'in' || op === 'nin') return ['json'];
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') return ['number'];
  if (op === 'contains' || op === 'starts_with') return ['text'];
  return ['text', 'number', 'boolean', 'json'];
}

export function kindOfValue(value: unknown): ValueKind {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (value === null || typeof value === 'object') return 'json';
  return 'text';
}

/** Typed value for an operator: what a new row or a changed operator starts with. */
export function defaultValue(op: ConditionOp, kind?: ValueKind): unknown {
  if (!opNeedsValue(op)) return undefined;
  const k = kind ?? valueKindsFor(op)[0];
  if (k === 'json') return op === 'in' || op === 'nin' ? [] : null;
  if (k === 'number') return 0;
  if (k === 'boolean') return true;
  return '';
}

/** Whether a parsed JSON value may be stored for this operator: `in` / `nin` match only against a list. */
export const acceptsJsonValue = (op: ConditionOp, value: unknown): boolean =>
  op === 'in' || op === 'nin' ? Array.isArray(value) : true;

/** Text typed into a value box → the typed value; undefined while the text is not valid for the kind. */
export function parseValueText(kind: ValueKind, text: string): unknown {
  if (kind === 'text') return text;
  if (kind === 'boolean') return text === 'true';
  if (kind === 'number') {
    if (text.trim() === '') return undefined;
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function conditionsFromValue(value: unknown): Condition[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((c) => ({
    path: typeof c.path === 'string' ? c.path : '',
    op: (CONDITION_OPS as readonly unknown[]).includes(c.op) ? (c.op as ConditionOp) : 'eq',
    ...(c.value !== undefined ? { value: c.value } : {}),
  }));
}

/** Change a row's operator; the value is reset when the new operator needs another kind (or none). */
export function withOp(c: Condition, op: ConditionOp): Condition {
  if (!opNeedsValue(op)) return { path: c.path, op };
  const kinds = valueKindsFor(op);
  const keep = c.value !== undefined && kinds.includes(kindOfValue(c.value));
  return { path: c.path, op, value: keep ? c.value : defaultValue(op) };
}

// ---- Switch cases: [{ branch, conditions[] }] ----

export interface SwitchCase {
  branch: string;
  conditions: Condition[];
}

export function casesFromValue(value: unknown): SwitchCase[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((c) => ({
    branch: typeof c.branch === 'string' ? c.branch : '',
    conditions: conditionsFromValue(c.conditions),
  }));
}

// ---- For Each body ----

export type BodyKind = 'capability' | 'workflow';

export function bodyKindOf(body: unknown): BodyKind {
  return isRecord(body) && isRecord(body.workflow) ? 'workflow' : 'capability';
}

/** The body after switching between a capability and a subworkflow (the other side is removed). */
export function switchBodyKind(body: unknown, kind: BodyKind): Record<string, unknown> {
  const b = isRecord(body) ? body : {};
  // Input, retry and timeout belong to the body, whichever side it runs.
  const common = {
    ...(b.input !== undefined ? { input: b.input } : {}),
    ...(b.retry !== undefined ? { retry: b.retry } : {}),
    ...(b.timeoutMs !== undefined ? { timeoutMs: b.timeoutMs } : {}),
  };
  return kind === 'workflow'
    ? { workflow: { key: '' }, ...common }
    : { capability: { type: 'core.http_request', version: 1 }, config: {}, ...common };
}
