import type { CanvasEdgeLike } from './model';

/**
 * Branches a step can emit: `core.if` follows `true` or `false`; `core.switch` follows one of its case
 * names or the default branch. Other steps do not branch (`undefined`). The server lint checks the
 * same names (`unknown_branch`).
 */
export function branchesOf(type: string, config: Record<string, unknown>): string[] | undefined {
  if (type === 'core.if') return ['true', 'false'];
  if (type !== 'core.switch') return undefined;
  const out: string[] = [];
  for (const c of Array.isArray(config.cases) ? config.cases : [])
    if (c && typeof c === 'object' && typeof (c as { branch?: unknown }).branch === 'string') {
      const b = (c as { branch: string }).branch;
      if (!out.includes(b)) out.push(b);
    }
  // The same rule as the server lint: any string, else the runtime default.
  const d = typeof config.defaultBranch === 'string' ? config.defaultBranch : 'default';
  if (!out.includes(d)) out.push(d);
  return out;
}

/** The first branch of a step that no outgoing connection follows yet; the first branch when all are taken. */
export function nextBranch(
  type: string,
  config: Record<string, unknown>,
  outgoing: CanvasEdgeLike[],
): string | undefined {
  const all = branchesOf(type, config);
  if (!all) return undefined;
  const used = new Set(outgoing.map((e) => e.data?.branch).filter((b): b is string => !!b));
  return all.find((b) => !used.has(b)) ?? all[0];
}
