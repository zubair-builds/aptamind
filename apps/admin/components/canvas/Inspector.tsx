'use client';

import { fieldsFor, needsRawConfig } from '@/lib/canvas/form-schema';
import { issuesAt, pathInNode, type CanvasNodeData } from '@/lib/canvas/model';
import type { CanvasCapability, CanvasIssue } from '@/lib/canvas/types';
import s from './canvas.module.css';
import type { BindingSource } from '@/lib/canvas/bindings';
import { START_ID, type RunInputRow } from '@/lib/canvas/start';
import { ConfigForm } from './ConfigForm';
import { InputsPanel } from './InputsPanel';
import { RunInputPanel } from './RunInputPanel';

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
  sources,
  runInputSources,
  onChange,
}: {
  nodeId: string;
  data: CanvasNodeData;
  capability: CanvasCapability | undefined;
  capabilities: CanvasCapability[];
  issues: CanvasIssue[];
  /** Outputs of the steps upstream of this one (never a step that does not lead into it). */
  sources: BindingSource[];
  runInputSources: BindingSource[];
  onChange: (patch: Partial<CanvasNodeData>) => void;
}) {
  if (nodeId === START_ID && data.capabilityType === 'core.manual_trigger')
    return <StartInspector data={data} issues={issues} onChange={onChange} />;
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
      <InputsPanel
        idBase={`${nodeId}-input`}
        schema={capability?.inputSchema}
        input={data.input}
        onChange={(input) => onChange({ input })}
        sources={[...sources, ...runInputSources]}
        issues={issues}
        sourceHint="Only steps connected into this one can be used. Steps run in the order of their connections."
      />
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

/** The Start node: where the workflow begins, and the values it is given when it runs. */
function StartInspector({
  data,
  issues,
  onChange,
}: {
  data: CanvasNodeData;
  issues: CanvasIssue[];
  onChange: (patch: Partial<CanvasNodeData>) => void;
}) {
  const rows: RunInputRow[] = data.runInput ?? [];
  return (
    <aside className={s.inspector} aria-label="Start settings">
      <h2 className={s.inspectorTitle}>Start</h2>
      <p className={s.inspectorMeta}>{START_ID} · core.manual_trigger</p>
      <p className={s.hint}>
        Every run begins here. It is connected to the first steps automatically and passes the run input on.
      </p>
      {issues.length > 0 && (
        <>
          <h3 className={s.section}>Issues</h3>
          <IssueList issues={issues} />
        </>
      )}
      <RunInputPanel rows={rows} onChange={(runInput) => onChange({ runInput })} />
    </aside>
  );
}

/** A selected connection: its branch when it leaves If or Switch, otherwise just the order it sets. */
export function EdgeInspector({
  from,
  to,
  branches,
  branch,
  onBranch,
}: {
  from: string;
  to: string;
  /** Branches the source step can follow; undefined when it does not branch. */
  branches: string[] | undefined;
  branch: string | undefined;
  onBranch: (branch: string | undefined) => void;
}) {
  return (
    <aside className={s.inspector} aria-label="Connection settings">
      <h2 className={s.inspectorTitle}>Connection</h2>
      <p className={s.inspectorMeta}>
        {from} → {to}
      </p>
      {branches ? (
        <label className={s.nodeField}>
          <span>Follow when the branch is</span>
          <select
            value={branch ?? ''}
            onChange={(e) => onBranch(e.target.value === '' ? undefined : e.target.value)}
          >
            <option value="">Always (no condition)</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className={s.hint}>
          This connection sets the order: {to} runs after {from}. Data moves through the bindings in each
          step's input.
        </p>
      )}
      {branches && (
        <p className={s.hint}>
          Give every connection leaving this step a branch, or the ones without will always run.
        </p>
      )}
    </aside>
  );
}
