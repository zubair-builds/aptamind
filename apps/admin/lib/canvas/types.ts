/** Shared shapes of the canvas client: the server's capability descriptors and validation issues. */

export type CanvasStage = 'connect' | 'understand' | 'enrich' | 'act' | 'control';
export const CANVAS_STAGES: readonly CanvasStage[] = ['connect', 'understand', 'enrich', 'act', 'control'];

export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $ref?: string;
  [key: string]: unknown;
}

/** One item of `GET /api/canvas/capabilities`. */
export interface CanvasCapability {
  type: string;
  version: number;
  key: string;
  title: string;
  description: string;
  category: string;
  stage: CanvasStage;
  tier: string;
  configSchema: JsonSchema;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}

/** One entry of `issues[]` from `POST /api/workflows/validate` (and the register 400). */
export interface CanvasIssue {
  nodeId?: string;
  path: string;
  message: string;
  level: 'error' | 'warn';
  code: string;
}
