'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  bindingOf,
  inputFields,
  isRefTemplate,
  sourceText,
  withBinding,
  type Binding,
  type BindingSource,
  type InputField,
} from '@/lib/canvas/bindings';
import { Button } from '@/components/ui/Button';
import { parseJsonText } from '@/lib/canvas/form-schema';
import { issuesAt } from '@/lib/canvas/model';
import type { CanvasIssue, JsonSchema } from '@/lib/canvas/types';
import b from './bindings.module.css';
import s from './editors.module.css';
import { FieldIssues, hasError } from './FieldIssues';
import { JsonField } from './JsonField';
import { useReportInvalid } from './validity';

const keyOf = (v: unknown): string => JSON.stringify(v) ?? '';

type Mode = 'unbound' | 'literal' | 'custom' | `ref:${string}`;
type Parsed = { ok: true; value: unknown } | { ok: false };

/**
 * A text box for a value that is not always valid text for it (a number, JSON). The value is committed
 * while the text parses; text that does not is kept and reported, never sent. Empty text clears it.
 */
function DraftInput({
  id,
  label,
  value,
  format,
  parse,
  onCommit,
  message,
  inputMode,
  placeholder,
  mono,
}: {
  id: string;
  label: string;
  value: unknown;
  format: (v: unknown) => string;
  parse: (text: string) => Parsed;
  onCommit: (v: unknown) => void;
  message: string;
  inputMode?: 'decimal';
  placeholder?: string;
  mono?: boolean;
}) {
  const [text, setText] = useState(() => format(value));
  const [bad, setBad] = useState(false);
  const committed = useRef(keyOf(value));
  useEffect(() => {
    if (keyOf(value) !== committed.current) {
      committed.current = keyOf(value);
      setText(format(value));
      setBad(false);
    }
  }, [value]);
  useReportInvalid(id, bad);
  return (
    <div className={s.cell}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        className={mono ? s.code : undefined}
        inputMode={inputMode}
        value={text}
        placeholder={placeholder}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const r = parse(e.target.value);
          setBad(!r.ok);
          if (r.ok) {
            committed.current = keyOf(r.value);
            onCommit(r.value);
          }
        }}
      />
      {bad && (
        <span className={s.error} role="alert">
          {message}
        </span>
      )}
    </div>
  );
}

const parseNumber = (text: string): Parsed => {
  if (text.trim() === '') return { ok: true, value: undefined };
  const n = Number(text);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
};
const parseJson = (text: string): Parsed => {
  const r = parseJsonText(text);
  return r.ok ? { ok: true, value: r.value } : { ok: false };
};
const JSON_MESSAGE = 'Not valid JSON. Use "text", a number, true, false, null, [ ] or { }.';

function modeOf(binding: Binding, sources: BindingSource[], local: Mode | null): Mode {
  if (binding.kind === 'literal') return 'literal';
  if (binding.kind === 'ref')
    return sources.some((x) => x.ref === binding.ref) ? `ref:${binding.ref}` : 'custom';
  return local ?? 'unbound';
}

function InputRow({
  id,
  field,
  input,
  onChange,
  sources,
  issues,
}: {
  id: string;
  field: InputField;
  input: unknown;
  onChange: (next: unknown) => void;
  sources: BindingSource[];
  issues: CanvasIssue[];
}) {
  const binding = bindingOf(input, field.name);
  // "A value I type" and "Custom reference" with nothing typed yet have no binding to derive from.
  const [local, setLocal] = useState<Mode | null>(null);
  useEffect(() => {
    // The picked mode only stands in for a binding that is not there yet; once a binding exists and
    // says something else (a source chosen from the JSON, say), the binding wins.
    if (binding.kind !== 'unbound' && local !== null && modeOf(binding, sources, null) !== local)
      setLocal(null);
  }, [binding, sources, local]);
  const mode = modeOf(binding, sources, local);
  const write = (next: Binding) => onChange(withBinding(input, field.name, next));

  const pick = (value: string) => {
    if (value === 'unbound') {
      setLocal(null);
      write({ kind: 'unbound' });
    } else if (value === 'literal') {
      setLocal('literal');
      write(field.kind === 'boolean' ? { kind: 'literal', value: true } : { kind: 'unbound' });
    } else if (value === 'custom') {
      setLocal('custom');
      if (!(binding.kind === 'ref' && mode === 'custom')) write({ kind: 'unbound' });
    } else {
      setLocal(null);
      const ref = value.slice('ref:'.length);
      write({
        kind: 'ref',
        ref,
        ...(binding.kind === 'ref' && binding.default !== undefined ? { default: binding.default } : {}),
      });
    }
  };

  const [showDetails, setShowDetails] = useState(false);
  const chosenRef = binding.kind === 'ref' ? binding.ref : undefined;
  const hidden = sources.filter((x) => x.detail && x.ref !== chosenRef);
  const shown = showDetails ? sources : sources.filter((x) => !x.detail || x.ref === chosenRef);
  const groups = [...new Set(shown.map((x) => x.group))];
  const invalid = hasError(issues);
  const errId = `${id}-issues`;
  const label = field.label;
  const ref = binding.kind === 'ref' ? binding : undefined;

  return (
    <li className={s.row}>
      <div className={`${s.cell} ${s.rowWide}`}>
        <span className={b.fieldTitle}>
          {label}
          {field.required && <span className={b.required}> (required)</span>}
        </span>
        {field.description && <span className={s.help}>{field.description}</span>}
      </div>
      <div className={`${s.cell} ${s.rowWide}`}>
        <label htmlFor={`${id}-source`}>{label} source</label>
        <select
          id={`${id}-source`}
          value={mode}
          aria-invalid={invalid || undefined}
          aria-describedby={issues.length > 0 ? errId : undefined}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="unbound">Not set</option>
          <option value="literal">A value I type</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {shown
                .filter((x) => x.group === g)
                .map((x) => (
                  <option key={x.ref} value={`ref:${x.ref}`}>
                    {sourceText(x)}
                  </option>
                ))}
            </optgroup>
          ))}
          <option value="custom">Custom reference…</option>
        </select>
        {hidden.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((v) => !v)}
          >
            {showDetails ? 'Hide artifact details' : `Show ${hidden.length} artifact details`}
          </Button>
        )}
      </div>

      {mode === 'literal' && (
        <div className={`${s.cell} ${s.rowWide}`}>
          {field.kind === 'string' && (
            <>
              <label htmlFor={`${id}-value`}>{label} value</label>
              <input
                id={`${id}-value`}
                type="text"
                value={binding.kind === 'literal' ? String(binding.value) : ''}
                onChange={(e) =>
                  write(
                    e.target.value === '' ? { kind: 'unbound' } : { kind: 'literal', value: e.target.value },
                  )
                }
              />
            </>
          )}
          {field.kind === 'number' && (
            <DraftInput
              id={`${id}-value`}
              label={`${label} value`}
              value={binding.kind === 'literal' ? binding.value : undefined}
              format={(v) => (v === undefined ? '' : String(v))}
              parse={parseNumber}
              inputMode="decimal"
              message="Enter a number."
              onCommit={(v) => write(v === undefined ? { kind: 'unbound' } : { kind: 'literal', value: v })}
            />
          )}
          {field.kind === 'boolean' && (
            <>
              <label htmlFor={`${id}-value`}>{label} value</label>
              <select
                id={`${id}-value`}
                value={binding.kind === 'literal' && binding.value === false ? 'no' : 'yes'}
                onChange={(e) => write({ kind: 'literal', value: e.target.value === 'yes' })}
              >
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </>
          )}
          {field.kind === 'json' && (
            <DraftInput
              id={`${id}-value`}
              label={`${label} value (JSON)`}
              value={binding.kind === 'literal' ? binding.value : undefined}
              format={(v) => (v === undefined ? '' : JSON.stringify(v))}
              parse={parseJson}
              message={JSON_MESSAGE}
              mono
              onCommit={(v) => write(v === undefined ? { kind: 'unbound' } : { kind: 'literal', value: v })}
            />
          )}
        </div>
      )}

      {mode === 'custom' && (
        <div className={`${s.cell} ${s.rowWide}`}>
          <label htmlFor={`${id}-ref`}>{label} reference</label>
          <input
            id={`${id}-ref`}
            type="text"
            className={s.code}
            value={ref?.ref ?? ''}
            placeholder="nodes.step.output.field or run.input.name or item.field"
            onChange={(e) =>
              write(
                e.target.value.trim() === ''
                  ? { kind: 'unbound' }
                  : {
                      kind: 'ref',
                      ref: e.target.value.trim(),
                      ...(ref?.default !== undefined ? { default: ref.default } : {}),
                    },
              )
            }
          />
        </div>
      )}

      {ref && (
        <>
          {mode !== 'custom' && (
            <p className={`${b.refLine} ${s.rowWide}`}>
              Reads <code className={b.refCode}>{ref.ref}</code>
            </p>
          )}
          <div className={s.rowWide}>
            <DraftInput
              id={`${id}-default`}
              label="Default if missing (JSON)"
              value={ref.default}
              format={(v) => (v === undefined ? '' : JSON.stringify(v))}
              parse={parseJson}
              message={JSON_MESSAGE}
              placeholder="none"
              mono
              onCommit={(v) =>
                write({ kind: 'ref', ref: ref.ref, ...(v !== undefined ? { default: v } : {}) })
              }
            />
          </div>
        </>
      )}
      <div className={s.rowWide}>
        <FieldIssues issues={issues} id={errId} />
      </div>
    </li>
  );
}

/**
 * The input of a step: one row per input property of the capability, each bound to nothing, a typed
 * value or a reference (run input, an upstream step's output, the current item). Writes the
 * `{ "$ref" }` templates the runtime substitutes. The raw JSON below is the fallback for anything the
 * rows cannot express; unknown keys in the template are kept as they are.
 */
export function InputsPanel({
  idBase,
  schema,
  input,
  onChange,
  sources,
  issues,
  issuePrefix = 'input',
  sourceHint,
}: {
  idBase: string;
  schema: JsonSchema | undefined;
  input: unknown;
  onChange: (next: unknown) => void;
  sources: BindingSource[];
  issues: CanvasIssue[];
  issuePrefix?: string;
  sourceHint?: string;
}) {
  const uid = useId();
  const { fields, alternatives } = inputFields(schema);
  const whole = isRefTemplate(input) ? input : undefined;
  const names = new Set(fields.map((f) => f.name));
  const rowIssues = (name: string) => issuesAt(issues, `${issuePrefix}.${name}`);
  const general = issues.filter(
    (i) => !fields.some((f) => rowIssues(f.name).includes(i)) && issuesAt([i], issuePrefix).length > 0,
  );
  const alternativeNames = fields.map((f) => f.name).join(' or ');

  return (
    <div className={s.field}>
      <FieldIssues issues={general} />
      {whole ? (
        <p className={s.help}>
          This step's whole input is bound to <code className={b.refCode}>{whole.$ref}</code>. Edit it as JSON
          below.
        </p>
      ) : fields.length === 0 ? (
        <p className={s.empty}>This step takes no input.</p>
      ) : (
        <>
          {alternatives && <p className={s.help}>Bind one of these: {alternativeNames}.</p>}
          <ul className={s.rows}>
            {fields.map((f) => (
              <InputRow
                key={f.name}
                id={`${uid}-${idBase}-${f.name}`}
                field={f}
                input={input}
                onChange={onChange}
                sources={sources}
                issues={rowIssues(f.name)}
              />
            ))}
          </ul>
          {sourceHint && <p className={s.help}>{sourceHint}</p>}
        </>
      )}
      <details className={`${s.details} ${b.rawBlock}`}>
        <summary>Edit input as JSON</summary>
        <JsonField
          id={`${idBase}-raw`}
          label="Input (JSON)"
          value={input}
          onChange={(v) => onChange(v === undefined ? {} : v)}
          help={names.size > 0 ? undefined : 'A key that is not an input of this step is kept as typed.'}
        />
      </details>
    </div>
  );
}
