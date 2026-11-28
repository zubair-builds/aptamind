import type { JsonSchema } from './types';

/**
 * JSON Schema (as served by `GET /api/canvas/capabilities`, zod `io: input`) → a flat list of form
 * fields. Only shapes a plain form can edit well become typed fields; everything else (unions,
 * records, arrays of objects, `{}`) is a `json` field edited as raw JSON. The server's validate
 * endpoint stays the authority: nothing here rejects a value.
 */

export type FieldKind =
  'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'string-list' | 'object' | 'json';

export interface Field {
  name: string;
  label: string;
  kind: FieldKind;
  description?: string;
  required: boolean;
  default?: unknown;
  /** `enum` options. */
  options?: string[];
  min?: number;
  max?: number;
  /** `object` kind: the nested fields (one level of `scope`-style groups). */
  fields?: Field[];
}

/** `inlineTextMaxBytes` → "Inline text max bytes". */
export function labelFor(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const typeOf = (s: JsonSchema): string | undefined => (Array.isArray(s.type) ? undefined : s.type);

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** Inclusive lower bound: `minimum`, or the exclusive bound (one above it for whole numbers). */
function lowerBound(schema: JsonSchema, t: 'number' | 'integer'): number | undefined {
  const exclusive = num(schema.exclusiveMinimum);
  return (
    schema.minimum ?? (exclusive === undefined ? undefined : t === 'integer' ? exclusive + 1 : exclusive)
  );
}

function upperBound(schema: JsonSchema, t: 'number' | 'integer'): number | undefined {
  const exclusive = num(schema.exclusiveMaximum);
  return (
    schema.maximum ?? (exclusive === undefined ? undefined : t === 'integer' ? exclusive - 1 : exclusive)
  );
}

function fieldFor(name: string, schema: JsonSchema, required: boolean, depth: number): Field {
  const base = {
    name,
    label: labelFor(name),
    required,
    description: typeof schema.description === 'string' ? schema.description : undefined,
    default: schema.default,
  };
  const t = typeOf(schema);
  if (schema.anyOf || schema.oneOf || schema.allOf || schema.$ref) return { ...base, kind: 'json' };
  if (Array.isArray(schema.enum) && schema.enum.every((v) => typeof v === 'string'))
    return { ...base, kind: 'enum', options: schema.enum as string[] };
  switch (t) {
    case 'string':
      return { ...base, kind: 'string' };
    case 'number':
    case 'integer':
      return { ...base, kind: t, min: lowerBound(schema, t), max: upperBound(schema, t) };
    case 'boolean':
      return { ...base, kind: 'boolean' };
    case 'array':
      return schema.items && typeOf(schema.items) === 'string' && !schema.items.enum
        ? { ...base, kind: 'string-list' }
        : { ...base, kind: 'json' };
    case 'object':
      if (depth < 1 && schema.properties && Object.keys(schema.properties).length > 0)
        return { ...base, kind: 'object', fields: fieldsFor(schema, depth + 1) };
      return { ...base, kind: 'json' };
    default:
      return { ...base, kind: 'json' };
  }
}

/** Fields of an object schema, in declaration order; none for a schema that is not an object. */
export function fieldsFor(schema: JsonSchema | undefined, depth = 0): Field[] {
  if (!schema || typeOf(schema) !== 'object' || !schema.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([name, s]) => fieldFor(name, s, required.has(name), depth));
}

/** True when the schema is not an object with properties: the whole config is edited as raw JSON. */
export const needsRawConfig = (schema: JsonSchema | undefined): boolean => fieldsFor(schema).length === 0;

/** An empty value for a field the user has not filled in. */
export function emptyValue(field: Field): unknown {
  if (field.default !== undefined) return field.default;
  switch (field.kind) {
    case 'string':
      return '';
    case 'string-list':
      return [];
    case 'boolean':
      return false;
    case 'object':
      return {};
    case 'json':
      return undefined;
    default:
      return undefined;
  }
}

/** The value to store for an edited field; `undefined` removes an optional key from the config. */
export function normalizeValue(field: Field, raw: unknown): unknown {
  if (field.kind === 'string') return raw === '' && !field.required ? undefined : raw;
  if (field.kind === 'number' || field.kind === 'integer') {
    if (raw === '' || raw === undefined || raw === null) return undefined;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? (field.kind === 'integer' ? Math.trunc(n) : n) : undefined;
  }
  if (field.kind === 'string-list' && Array.isArray(raw)) return raw;
  if (field.kind === 'object' && raw && typeof raw === 'object') {
    const entries = Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return entries.length === 0 && !field.required ? undefined : Object.fromEntries(entries);
  }
  return raw;
}

/** `config` with one field set (or removed); other keys, including unknown ones, are kept. */
export function setConfigField(
  config: Record<string, unknown>,
  field: Field,
  raw: unknown,
): Record<string, unknown> {
  const next = { ...config };
  const value = normalizeValue(field, raw);
  if (value === undefined) delete next[field.name];
  else next[field.name] = value;
  return next;
}

/** Config for a step the user just added: required fields that have no default get an empty value. */
export function emptyConfig(schema: JsonSchema | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fieldsFor(schema)) {
    if (!f.required) continue;
    const v = emptyValue(f);
    if (v !== undefined) out[f.name] = v;
  }
  return out;
}

export type ParsedJson = { ok: true; value: unknown } | { ok: false; message: string };

/** Raw-JSON field text → value. Empty text is "unset" (`undefined`). */
export function parseJsonText(text: string): ParsedJson {
  if (text.trim() === '') return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Not valid JSON' };
  }
}

export const jsonText = (value: unknown): string =>
  value === undefined ? '' : JSON.stringify(value, null, 2);
