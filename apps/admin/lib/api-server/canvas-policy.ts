import type { ParsedWorkflowSpec } from '@aptamind/workflow-sdk';

/**
 * Canvas authoring policy (ADR-0024). The visual canvas is an untrusted authoring surface: the
 * palette is a convenience, not a boundary, so the server decides what a canvas-origin workflow
 * may contain. This lives in the admin composition layer, not in a Foundation package; the
 * runtime stays generic and the policy is enforced where specs enter through the canvas routes.
 *
 * Deny by default: a capability that is not in an explicit tier is refused, so a newly added
 * capability is never reachable from the canvas until someone decides it should be.
 */

export const CANVAS_KEY_PREFIX = 'canvas.';
export const CANVAS_ORIGIN_LABEL = { origin: 'canvas' } as const;

export type CanvasStage = 'connect' | 'understand' | 'enrich' | 'act' | 'control';
export type CanvasTier = 'A' | 'B' | 'C' | 'private' | 'unlisted';

/** Tier A: allowed. Reads, parsers, pure transforms, control flow and proposal/review raisers. */
const TIER_A: Readonly<Record<string, CanvasStage>> = {
  'core.manual_trigger': 'control',
  'core.for_each': 'control',
  'core.if': 'control',
  'core.switch': 'control',
  // Only for a `canvas.*` child (see `scanSpec`).
  'core.execute_subworkflow': 'control',
  'core.http_request': 'connect',
  'core.browser_fetch': 'connect',
  'core.browser_crawl': 'connect',
  'core.load_artifact': 'connect',
  'core.parse_csv': 'understand',
  'core.parse_json': 'understand',
  'core.ai_extract': 'understand',
  'core.map_fields': 'enrich',
  'core.filter': 'enrich',
  'core.dedupe_records': 'enrich',
  'core.store_artifact': 'act',
  // Market reads and transforms (pure; no canonical writes).
  'market.locate_sponsor_register_csv': 'connect',
  'market.locate_register_download': 'connect',
  'market.parse_register_snapshot': 'understand',
  'market.determine_employment_intelligence': 'understand',
  'market.interpret_job': 'understand',
  'market.map_company_directory': 'enrich',
  'market.map_ats_board_directory': 'enrich',
  'market.select_companies_for_discovery': 'enrich',
  'market.select_jobs_due_verification': 'enrich',
  'market.select_outdated_job_interpretations': 'enrich',
  'market.dataset_import_report': 'enrich',
  'market.report_reinterpret_backfill': 'enrich',
  // Proposal / review raisers: the only way a canvas workflow influences canonical data.
  'market.create_review_item': 'act',
  'market.propose_job_requirements': 'act',
};

/** Tier B: off until separately approved (snapshot acquisition and signal/observation writers). */
const TIER_B: ReadonlySet<string> = new Set([
  'market.acquire_snapshot',
  'market.create_company_observation',
  'market.write_lifecycle_signals',
  'market.write_company_change_signals',
  'market.check_dataset_unchanged',
]);

/** Capabilities whose Tier A status depends on their config (see `scanSpec`). */
const HOST_SCOPED: ReadonlySet<string> = new Set([
  'core.http_request',
  'core.browser_fetch',
  'core.browser_crawl',
]);

export function classifyCapability(type: string): CanvasTier {
  if (type in TIER_A) return 'A';
  if (type.startsWith('professional.')) return 'private';
  if (TIER_B.has(type)) return 'B';
  // Every other Market capability mutates or reconciles canonical data (or is an internal step of
  // a code-owned import workflow): Tier C.
  if (type.startsWith('market.')) return 'C';
  return 'unlisted';
}

export function isCanvasCapabilityAllowed(type: string): boolean {
  return classifyCapability(type) === 'A';
}

export function canvasStage(type: string): CanvasStage | undefined {
  return TIER_A[type];
}

export function allowedCanvasCapabilityTypes(): string[] {
  return Object.keys(TIER_A);
}

export interface PolicyIssue {
  nodeId?: string;
  path: string;
  message: string;
  level: 'error';
  code: string;
}

const RESERVED_KEY_PREFIXES = ['professional.', 'market.', 'core.'] as const;

/** Keys the canvas must never create: private-domain and code-owned namespaces. */
export function isReservedWorkflowKey(key: string): boolean {
  return RESERVED_KEY_PREFIXES.some((p) => key.startsWith(p));
}

export function keyIssues(key: string): PolicyIssue[] {
  if (key.startsWith(CANVAS_KEY_PREFIX)) return [];
  const reserved = isReservedWorkflowKey(key);
  return [
    {
      path: 'key',
      level: 'error',
      code: reserved ? 'reserved_key' : 'key_prefix',
      message: reserved
        ? `Workflow key ${key} is reserved. Choose a different key.`
        : `Canvas workflow keys must start with "${CANVAS_KEY_PREFIX}".`,
    },
  ];
}

/** Canvas workflows always carry `origin=canvas`; a client-supplied origin is overridden. */
export function stampCanvasLabels(labels: Record<string, string> | undefined): Record<string, string> {
  return { ...labels, ...CANVAS_ORIGIN_LABEL };
}

/**
 * `CANVAS_AUTHORING_ENABLED` gates canvas authoring and the canvas write routes. Read here, in the
 * composition layer (ADR-0024), not in `packages/config`. On unless explicitly turned off, so
 * local development works out of the box and a shared deployment can switch it off.
 */
export function canvasAuthoringEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.CANVAS_AUTHORING_ENABLED?.trim().toLowerCase();
  return !(v === 'false' || v === '0' || v === 'off' || v === 'no');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function describeTier(type: string, tier: CanvasTier): string {
  switch (tier) {
    case 'private':
      return `${type} belongs to a private domain and is never available on the canvas`;
    case 'B':
      return `${type} writes canonical records and is not enabled on the canvas`;
    case 'C':
      return `${type} mutates or reconciles canonical data and is not available on the canvas`;
    default:
      return `${type} is not available on the canvas`;
  }
}

/**
 * Policy scan of a spec: key, then every node's capability, recursively through `core.for_each`
 * bodies (capability or subworkflow) and `core.execute_subworkflow`. Pure and synchronous; it
 * works on the raw config so it also covers a config the capability schema would reject.
 */
export function scanSpec(spec: Pick<ParsedWorkflowSpec, 'key' | 'nodes'>): PolicyIssue[] {
  const issues: PolicyIssue[] = [...keyIssues(spec.key)];
  const refuse = (nodeId: string, path: string, type: string) =>
    issues.push({
      nodeId,
      path,
      level: 'error',
      code: 'capability_not_allowed',
      message: describeTier(type, classifyCapability(type)),
    });
  const childKey = (nodeId: string, path: string, key: unknown) => {
    if (typeof key !== 'string' || !key.startsWith(CANVAS_KEY_PREFIX))
      issues.push({
        nodeId,
        path,
        level: 'error',
        code: 'subworkflow_not_allowed',
        message: `A canvas workflow may only run "${CANVAS_KEY_PREFIX}*" subworkflows`,
      });
  };
  const needsScope = (nodeId: string, path: string, type: string, config: unknown) => {
    if (!HOST_SCOPED.has(type)) return;
    const scope = isRecord(config) ? config.scope : undefined;
    const hosts = isRecord(scope) ? scope.allowedHosts : undefined;
    if (!Array.isArray(hosts) || hosts.length === 0 || !hosts.every((h) => typeof h === 'string' && h.trim()))
      issues.push({
        nodeId,
        path: `${path}.scope.allowedHosts`,
        level: 'error',
        code: 'scope_required',
        message: `${type} needs config.scope.allowedHosts so the canvas cannot reach arbitrary hosts`,
      });
  };

  // One capability use (a node, or a for_each body), checked then recursed into.
  const scanUse = (nodeId: string, path: string, type: string, config: unknown): void => {
    if (!isCanvasCapabilityAllowed(type)) {
      refuse(nodeId, `${path}.capability`, type);
      return;
    }
    needsScope(nodeId, `${path}.config`, type, config);
    const cfg = isRecord(config) ? config : {};
    if (type === 'core.execute_subworkflow') childKey(nodeId, `${path}.config.workflowKey`, cfg.workflowKey);
    if (type === 'core.for_each' && isRecord(cfg.body)) {
      const body = cfg.body;
      const bodyPath = `${path}.config.body`;
      if (isRecord(body.capability) && typeof body.capability.type === 'string')
        scanUse(nodeId, bodyPath, body.capability.type, body.config);
      if (isRecord(body.workflow)) childKey(nodeId, `${bodyPath}.workflow.key`, body.workflow.key);
    }
  };
  for (const [i, node] of spec.nodes.entries())
    scanUse(node.id, `nodes.${i}`, node.capability.type, node.config);
  return issues;
}
