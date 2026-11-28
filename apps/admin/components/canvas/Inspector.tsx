'use client';

import { fieldsFor, needsRawConfig } from '@/lib/canvas/form-schema';
import { issuesAt, pathInNode, type CanvasNodeData } from '@/lib/canvas/model';
import type { CanvasCapability, CanvasIssue } from '@/lib/canvas/types';
import s from './canvas.module.css';
import { ConfigForm } from './ConfigForm';
import { JsonField } from './JsonField';

/** True when the form shows this issue next to its own field, so the summary need not repeat it. */
function shownInline(issue: CanvasIssue, capability: CanvasCapability | undefined): boolean {
  const p = pathInNode(issue.path) ?? '';
  if (p === 'input' || p.startsWith('input.')) return true;
  const schema = capability?.configSchema;
  if (needsRawConfig(schema)) return p === 'config' || p.startsWith('config.');
  const field = /^config\.([^.]+)/.exec(p)?.[1];
  return field !== undefined && fieldsFor(schema).some((f) => f.name === field);
}

/** Per-node issues from the server's validate endpoint, errors first. */
export function IssueList({ issues }: { issues: CanvasIssue[] }) {
  if (issues.length === 0) return null;
  const sorted = [...issues].sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
  return (
    <ul className={s.issueList} aria-label="Issues">
      {sorted.map((i, n) => (
        <li
          key={`${i.path}-${n}`}
          className={`${s.issue} ${i.level === 'error' ? s.issueError : s.issueWarn}`}
        >
          <strong>{i.level === 'error' ? 'Error' : 'Note'}:</strong> {i.message}
          <div className={s.issuePath}>{i.path}</div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Right-hand panel for the selected step: its title, a schema-driven form for the capability's
 * config (hand-built editors for Map Fields, For Each and conditions), the input template as raw
 * JSON, and the server's issues for the step. The server is the authority; nothing is blocked here.
 */
export function Inspector({
  nodeId,
  data,
  capability,
  capabilities,
  issues,
  onChange,
}: {
  nodeId: string;
  data: CanvasNodeData;
  capability: CanvasCapability | undefined;
  capabilities: CanvasCapability[];
  issues: CanvasIssue[];
  onChange: (patch: Partial<CanvasNodeData>) => void;
}) {
  const summary = issues.filter((i) => !shownInline(i, capability));
  return (
    <aside className={s.inspector} aria-label="Step settings">
      <h2 className={s.inspectorTitle}>{data.label || 'Untitled step'}</h2>
      <p className={s.inspectorMeta}>
        {nodeId} · {data.capabilityType}@{data.capabilityVersion}
      </p>
      {capability?.description && <p className={s.hint}>{capability.description}</p>}

      <label className={s.nodeField}>
        <span>Step name</span>
        <input value={data.label} onChange={(e) => onChange({ label: e.target.value })} />
      </label>

      {summary.length > 0 && (
        <>
          <h3 className={s.section}>Issues</h3>
          <IssueList issues={summary} />
        </>
      )}

      <h3 className={s.section}>Settings</h3>
      <ConfigForm
        schema={capability?.configSchema}
        capabilityType={data.capabilityType}
        config={data.config}
        onChange={(config) => onChange({ config })}
        issues={issues}
        capabilities={capabilities}
      />

      <h3 className={s.section}>Input</h3>
      <JsonField
        id={`${nodeId}-input`}
        label="Input (JSON)"
        value={data.input}
        onChange={(input) => onChange({ input })}
        issues={issuesAt(issues, 'input')}
      />
      <p className={s.hint}>
        Bind a value from an earlier step with {'{ "$ref": "nodes.<step id>.output.<path>" }'}. Steps run in
        the order of their connections.
      </p>
    </aside>
  );
}

/** The panel before a step is selected; it keeps its width so the canvas does not shift on selection. */
export function InspectorEmpty() {
  return (
    <aside className={s.inspector} aria-label="No step selected">
      <p className={s.hint}>Select a step on the canvas to edit its settings.</p>
    </aside>
  );
}
