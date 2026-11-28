/**
 * The Start node and the workflow's run input. Start is a real `core.manual_trigger` step: the canvas
 * adds it, connects it to every entry step, and binds its `payload` to the whole run input. Steps bind
 * straight to `run.input.<name>`; the Start node's rows become the workflow `inputSchema`.
 */

export const START_ID = 'start';
export const START_CAPABILITY = { type: 'core.manual_trigger', version: 1 } as const;
export const START_INPUT = { payload: { $ref: 'run.input' } } as const;

export type RunInputType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';

export const RUN_INPUT_TYPES: readonly RunInputType[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
];

export const RUN_INPUT_TYPE_LABELS: Record<RunInputType, string> = {
  string: 'Text',
  number: 'Number',
  integer: 'Whole number',
  boolean: 'Yes/no',
  array: 'List (JSON)',
  object: 'Object (JSON)',
};

export interface RunInputRow {
  name: string;
  type: RunInputType;
  required: boolean;
  description?: string;
}

/** Names that can be used in a `run.input.<name>` reference (the ref syntax splits on dots). */
export const RUN_INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** Rows with a usable name, in order. */
export const namedRows = (rows: readonly RunInputRow[] | undefined): RunInputRow[] =>
  (rows ?? []).filter((r) => RUN_INPUT_NAME.test(r.name.trim()) && r.name.trim() === r.name);

/** Rows → the workflow `inputSchema` (JSON Schema); undefined when there are no named rows. */
export function runInputSchema(
  rows: readonly RunInputRow[] | undefined,
): Record<string, unknown> | undefined {
  const named = namedRows(rows);
  if (named.length === 0) return undefined;
  // A name used twice counts once, as the last row says (the panel tells the user so).
  const last = new Map<string, RunInputRow>();
  for (const r of named) last.set(r.name, r);
  const unique = [...last.values()];
  const properties: Record<string, unknown> = {};
  for (const r of unique)
    properties[r.name] = {
      type: r.type,
      ...(r.description?.trim() ? { description: r.description.trim() } : {}),
    };
  const required = [...new Set(unique.filter((r) => r.required).map((r) => r.name))];
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
}

export interface RunInputProblems {
  /** Names used by more than one row (the later row wins in the schema). */
  duplicates: string[];
  /** Rows that have text in the name but cannot be referenced. */
  invalid: string[];
}

export function runInputProblems(rows: readonly RunInputRow[] | undefined): RunInputProblems {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const invalid: string[] = [];
  for (const r of rows ?? []) {
    if (r.name === '') continue;
    if (!RUN_INPUT_NAME.test(r.name)) {
      invalid.push(r.name);
      continue;
    }
    if (seen.has(r.name)) duplicates.add(r.name);
    seen.add(r.name);
  }
  return { duplicates: [...duplicates], invalid };
}
