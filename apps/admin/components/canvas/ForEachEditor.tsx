'use client';

import { useId, type ReactNode } from 'react';
import { bodyKindOf, switchBodyKind, type BodyKind } from '@/lib/canvas/editors';
import { ITEM_SOURCES, type BindingSource } from '@/lib/canvas/bindings';
import { pathInNode } from '@/lib/canvas/model';
import { initialConfig } from '@/lib/canvas/palette';
import type { CanvasCapability, CanvasIssue } from '@/lib/canvas/types';
import { FieldIssues } from './FieldIssues';
import { InputsPanel } from './InputsPanel';
import { JsonField } from './JsonField';
import s from './editors.module.css';

type Body = Record<string, unknown>;

const isRecord = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Steps that cannot run once per item: control flow and triggers (a loop inside a loop body is not offered). */
const NOT_A_BODY = new Set(['core.for_each', 'core.if', 'core.switch', 'core.manual_trigger']);

const BODY_KINDS: { kind: BodyKind; label: string }[] = [
  { kind: 'capability', label: 'A step' },
  { kind: 'workflow', label: 'A canvas workflow' },
];

/**
 * For Each body: what runs for every item, either one step (with its own settings) or a registered
 * canvas workflow, and the input it receives. Retry and timeout set on the body are kept untouched.
 */
export function ForEachEditor({
  value,
  onChange,
  issues,
  capabilities,
  runInputSources = [],
  renderSettings,
}: {
  value: unknown;
  onChange: (body: Body) => void;
  issues: CanvasIssue[];
  capabilities: CanvasCapability[];
  /** `run.input.<name>` sources a body input can bind to. */
  runInputSources?: BindingSource[];
  /** The nested settings form for the chosen step (supplied by ConfigForm). */
  renderSettings: (
    capability: CanvasCapability,
    config: Record<string, unknown>,
    setConfig: (next: Record<string, unknown>) => void,
    issues: CanvasIssue[],
  ) => ReactNode;
}) {
  const id = useId();
  const body: Body = isRecord(value) ? value : {};
  const kind = bodyKindOf(body);
  const cap = isRecord(body.capability) ? body.capability : {};
  const workflow = isRecord(body.workflow) ? body.workflow : {};
  const type = typeof cap.type === 'string' ? cap.type : '';
  const version = typeof cap.version === 'number' ? cap.version : 1;
  const selected =
    capabilities.find((c) => c.type === type && c.version === version) ??
    capabilities.find((c) => c.type === type);
  const selectedKey = selected?.key ?? '';
  const choices = capabilities.filter((c) => !NOT_A_BODY.has(c.type) || c.type === type);
  const versioned = (c: CanvasCapability) =>
    capabilities.some((o) => o.type === c.type && o.version !== c.version) ? ` v${c.version}` : '';
  const config = isRecord(body.config) ? body.config : {};
  const topLevel = issues.filter((i) => !(pathInNode(i.path) ?? '').startsWith('config.body.config'));

  const setInput = (input: unknown) => {
    const next = { ...body };
    if (input === undefined) delete next.input;
    else next.input = input;
    onChange(next);
  };

  return (
    <fieldset className={s.group}>
      <legend className={s.legend}>Run for each item</legend>
      <div className={s.checkGroup} role="radiogroup" aria-label="Run for each item">
        {BODY_KINDS.map((k) => (
          <label key={k.kind}>
            <input
              type="radio"
              name={`${id}-kind`}
              checked={kind === k.kind}
              onChange={() => kind !== k.kind && onChange(switchBodyKind(body, k.kind))}
            />
            {k.label}
          </label>
        ))}
      </div>

      {kind === 'capability' ? (
        <>
          <div className={s.field}>
            <label htmlFor={`${id}-step`}>Step</label>
            <select
              id={`${id}-step`}
              value={selectedKey || type}
              onChange={(e) => {
                const next = capabilities.find((c) => c.key === e.target.value);
                if (!next) return;
                onChange({
                  ...body,
                  capability: { type: next.type, version: next.version },
                  config: initialConfig(next.type),
                });
              }}
            >
              {!selected && <option value={type}>{type || 'Choose a step'}</option>}
              {choices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.title} ({c.type}
                  {versioned(c)})
                </option>
              ))}
            </select>
          </div>
          {selected && (
            <fieldset className={s.group}>
              <legend className={s.legend}>Step settings</legend>
              {renderSettings(selected, config, (next) => onChange({ ...body, config: next }), issues)}
            </fieldset>
          )}
        </>
      ) : (
        <>
          <div className={s.field}>
            <label htmlFor={`${id}-key`}>Workflow key (required)</label>
            <input
              id={`${id}-key`}
              type="text"
              value={typeof workflow.key === 'string' ? workflow.key : ''}
              placeholder="canvas.my-workflow"
              onChange={(e) => onChange({ ...body, workflow: { ...workflow, key: e.target.value } })}
            />
            <p className={s.help}>The key of a workflow built on the canvas. It starts with canvas.</p>
          </div>
          <div className={s.field}>
            <label htmlFor={`${id}-version`}>Version</label>
            <input
              id={`${id}-version`}
              type="number"
              min={1}
              step={1}
              value={typeof workflow.version === 'number' ? workflow.version : ''}
              placeholder="Latest"
              onChange={(e) => {
                const { version: _drop, ...rest } = workflow;
                const n = Number(e.target.value);
                onChange({
                  ...body,
                  workflow:
                    e.target.value === '' || !Number.isFinite(n) ? rest : { ...rest, version: Math.trunc(n) },
                });
              }}
            />
          </div>
        </>
      )}

      {kind === 'capability' && selected ? (
        <fieldset className={s.group}>
          <legend className={s.legend}>Input for each item</legend>
          <InputsPanel
            idBase={`${id}-input`}
            schema={selected.inputSchema}
            input={body.input}
            onChange={setInput}
            sources={[...ITEM_SOURCES, ...runInputSources]}
            issues={issues}
            issuePrefix="config.body.input"
            sourceHint={
              'For a field of the item choose "Custom reference…" and enter item.<field>, for example item.url.'
            }
          />
        </fieldset>
      ) : (
        <JsonField
          id={`${id}-input`}
          label="Input for each item"
          value={body.input}
          onChange={setInput}
          help={
            'Use {"$ref":"item"} for the whole item, {"$ref":"item.url"} for a field of it, or {"$ref":"itemIndex"} for its position.'
          }
          issues={issues.filter((i) => (pathInNode(i.path) ?? '').startsWith('config.body.input'))}
        />
      )}
      <FieldIssues
        issues={topLevel.filter((i) => !(pathInNode(i.path) ?? '').startsWith('config.body.input'))}
      />
    </fieldset>
  );
}
