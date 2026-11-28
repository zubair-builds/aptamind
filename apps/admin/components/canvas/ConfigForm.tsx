'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { BindingSource } from '@/lib/canvas/bindings';
import { fieldsFor, needsRawConfig, setConfigField, type Field } from '@/lib/canvas/form-schema';
import { issuesAt } from '@/lib/canvas/model';
import type { CanvasCapability, CanvasIssue, JsonSchema } from '@/lib/canvas/types';
import { Button, IconButton } from '@/components/ui/Button';
import { ConditionsEditor, SwitchCasesEditor } from './ConditionsEditor';
import { FieldIssues, hasError } from './FieldIssues';
import { ForEachEditor } from './ForEachEditor';
import { JsonField } from './JsonField';
import { MapFieldsEditor } from './MapFieldsEditor';
import s from './editors.module.css';
import { useReportInvalid } from './validity';

type Config = Record<string, unknown>;

const isRecord = (v: unknown): v is Config => typeof v === 'object' && v !== null && !Array.isArray(v);

/** "Allowed hosts" → "allowed host" (for an "Add allowed host" button). */
function singular(label: string): string {
  const l = label.toLowerCase();
  if (l.endsWith('ies')) return `${l.slice(0, -3)}y`;
  return l.endsWith('s') ? l.slice(0, -1) : l;
}

const labelText = (f: Field): string => (f.required ? `${f.label} (required)` : f.label);

function StringList({
  id,
  field,
  value,
  onChange,
  describedBy,
}: {
  id: string;
  field: Field;
  value: unknown;
  onChange: (next: string[]) => void;
  describedBy?: string;
}) {
  const items = Array.isArray(value) ? value.map((v) => String(v)) : [];
  return (
    <div className={s.field} role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy}>
      <span id={`${id}-label`} className={s.legend}>
        {labelText(field)}
      </span>
      <ul className={s.list}>
        {items.map((item, i) => (
          <li key={i} className={s.listRow}>
            <input
              type="text"
              aria-label={`${field.label} ${i + 1}`}
              value={item}
              onChange={(e) => onChange(items.map((x, n) => (n === i ? e.target.value : x)))}
            />
            <IconButton
              label={`Remove ${singular(field.label)} ${i + 1}`}
              icon="x"
              onClick={() => onChange(items.filter((_, n) => n !== i))}
            />
          </li>
        ))}
      </ul>
      <div>
        <Button size="sm" onClick={() => onChange([...items, ''])}>
          {`Add ${singular(field.label)}`}
        </Button>
      </div>
    </div>
  );
}

/**
 * A number box that keeps what was typed ("0.", "1e3") and commits only a finite number (a whole
 * number for integer fields). Empty text clears the value.
 */
function NumberInput({
  id,
  field,
  value,
  onChange,
  invalid,
  describedBy,
}: {
  id: string;
  field: Field;
  value: unknown;
  onChange: (raw: unknown) => void;
  invalid: true | undefined;
  describedBy?: string;
}) {
  const [text, setText] = useState(() => (typeof value === 'number' ? String(value) : ''));
  const [bad, setBad] = useState(false);
  const committed = useRef(value);
  useEffect(() => {
    // Take a value that changed from outside; keep the text while it still means the same number.
    if (value !== committed.current) {
      committed.current = value;
      setText(typeof value === 'number' ? String(value) : '');
      setBad(false);
    }
  }, [value]);
  const whole = field.kind === 'integer';
  useReportInvalid(id, bad);
  return (
    <>
      <input
        id={id}
        type="text"
        inputMode={whole ? 'numeric' : 'decimal'}
        value={text}
        placeholder={typeof field.default === 'number' ? String(field.default) : undefined}
        aria-invalid={bad || invalid}
        aria-describedby={describedBy}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          if (next.trim() === '') {
            setBad(false);
            committed.current = undefined;
            onChange(undefined);
            return;
          }
          const n = Number(next);
          if (!Number.isFinite(n) || (whole && !Number.isInteger(n))) {
            setBad(true);
            return;
          }
          setBad(false);
          committed.current = n;
          onChange(n);
        }}
      />
      {bad && (
        <p className={s.error} role="alert">
          {whole ? 'Enter a whole number.' : 'Enter a number.'}
        </p>
      )}
    </>
  );
}

interface FieldCtx {
  runInputSources: BindingSource[];
  capabilityType: string;
  capabilities: CanvasCapability[];
  issues: CanvasIssue[];
  issuePrefix: string;
  /** Custom editors apply to top-level fields only. */
  top: boolean;
}

function FieldControl({
  field,
  value,
  onChange,
  ctx,
  idBase,
}: {
  field: Field;
  value: unknown;
  onChange: (raw: unknown) => void;
  ctx: FieldCtx;
  idBase: string;
}) {
  const id = `${idBase}-${field.name}`;
  const fieldIssues = issuesAt(ctx.issues, `${ctx.issuePrefix}.${field.name}`);
  const custom = ctx.top ? `${ctx.capabilityType}:${field.name}` : '';

  switch (custom) {
    case 'core.map_fields:mapping':
      return <MapFieldsEditor value={value} onChange={onChange} issues={fieldIssues} />;
    case 'core.filter:conditions':
    case 'core.if:conditions':
      return <ConditionsEditor value={value} onChange={onChange} issues={fieldIssues} />;
    case 'core.switch:cases':
      return <SwitchCasesEditor value={value} onChange={onChange} issues={fieldIssues} />;
    case 'core.for_each:body':
      return (
        <ForEachEditor
          value={value}
          onChange={onChange}
          issues={fieldIssues}
          capabilities={ctx.capabilities}
          runInputSources={ctx.runInputSources}
          renderSettings={(capability, config, setConfig, issues) => (
            <ConfigForm
              schema={capability.configSchema}
              capabilityType={capability.type}
              config={config}
              onChange={setConfig}
              issues={issues}
              capabilities={ctx.capabilities}
              runInputSources={ctx.runInputSources}
              issuePrefix={`${ctx.issuePrefix}.body.config`}
            />
          )}
        />
      );
    default:
      break;
  }

  const helpId = field.description ? `${id}-help` : undefined;
  const errId = fieldIssues.length > 0 ? `${id}-issues` : undefined;
  const describedBy = [helpId, errId].filter(Boolean).join(' ') || undefined;
  const invalid = hasError(fieldIssues) || undefined;
  const help = field.description ? (
    <p id={helpId} className={s.help}>
      {field.description}
    </p>
  ) : null;
  const issueList = <FieldIssues issues={fieldIssues} id={errId} />;
  const wrap = (control: ReactNode) => (
    <div className={s.field}>
      <label htmlFor={id}>{labelText(field)}</label>
      {control}
      {help}
      {issueList}
    </div>
  );

  switch (field.kind) {
    case 'string':
      return wrap(
        <input
          id={id}
          type="text"
          value={typeof value === 'string' ? value : ''}
          placeholder={typeof field.default === 'string' ? field.default : undefined}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />,
      );
    case 'number':
    case 'integer':
      return wrap(
        <NumberInput
          id={id}
          field={field}
          value={value}
          onChange={onChange}
          invalid={invalid}
          describedBy={describedBy}
        />,
      );
    case 'boolean':
      return (
        <div className={s.field}>
          <span className={s.checkRow}>
            <input
              id={id}
              type="checkbox"
              checked={typeof value === 'boolean' ? value : field.default === true}
              aria-describedby={describedBy}
              onChange={(e) => onChange(e.target.checked)}
            />
            <label htmlFor={id}>{labelText(field)}</label>
          </span>
          {help}
          {issueList}
        </div>
      );
    case 'enum':
      return wrap(
        <select
          id={id}
          value={typeof value === 'string' ? value : ''}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
        >
          {!field.required && <option value="">Not set</option>}
          {(field.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>,
      );
    case 'string-list':
      return (
        <div>
          <StringList id={id} field={field} value={value} onChange={onChange} describedBy={describedBy} />
          {help}
          {issueList}
        </div>
      );
    case 'object': {
      const obj = isRecord(value) ? value : {};
      return (
        <fieldset className={s.group} aria-describedby={describedBy}>
          <legend className={s.legend}>{labelText(field)}</legend>
          {help}
          {(field.fields ?? []).map((sub) => (
            <FieldControl
              key={sub.name}
              field={sub}
              value={obj[sub.name]}
              idBase={id}
              ctx={{ ...ctx, top: false, issuePrefix: `${ctx.issuePrefix}.${field.name}` }}
              onChange={(raw) => onChange(setConfigField(obj, sub, raw))}
            />
          ))}
          {issueList}
        </fieldset>
      );
    }
    default:
      return (
        <JsonField
          id={id}
          label={labelText(field)}
          help={field.description}
          value={value}
          issues={fieldIssues}
          onChange={onChange}
        />
      );
  }
}

/**
 * The step's settings, generated from the capability's JSON Schema. Typed fields where a plain control
 * fits, hand-built editors for Map Fields, For Each, Filter/If conditions and Switch cases, raw JSON
 * for the rest (or for the whole config when the schema has no usable properties). Keys the schema
 * does not list are kept as they are.
 */
export function ConfigForm({
  schema,
  capabilityType,
  config,
  onChange,
  issues,
  capabilities,
  issuePrefix = 'config',
  runInputSources = [],
}: {
  schema: JsonSchema | undefined;
  capabilityType: string;
  config: Config;
  onChange: (next: Config) => void;
  issues: CanvasIssue[];
  capabilities: CanvasCapability[];
  /** Where this config sits inside the node, for matching the server's issue paths. */
  issuePrefix?: string;
  /** `run.input.<name>` sources for bindings inside a For Each body. */
  runInputSources?: BindingSource[];
}) {
  const idBase = useId();
  if (needsRawConfig(schema)) {
    return (
      <JsonField
        id={`${idBase}-config`}
        label="Settings (JSON object)"
        help="This step has no form. Enter its settings as a JSON object."
        value={config}
        issues={issuesAt(issues, issuePrefix)}
        onChange={(v) => {
          if (v === undefined) onChange({});
          else if (isRecord(v)) onChange(v);
        }}
      />
    );
  }
  const ctx: FieldCtx = { capabilityType, capabilities, issues, issuePrefix, runInputSources, top: true };
  const fields = fieldsFor(schema);
  return (
    <div>
      {fields.map((f) => (
        <FieldControl
          key={f.name}
          field={f}
          value={config[f.name]}
          idBase={idBase}
          ctx={ctx}
          onChange={(raw) => onChange(setConfigField(config, f, raw))}
        />
      ))}
    </div>
  );
}
