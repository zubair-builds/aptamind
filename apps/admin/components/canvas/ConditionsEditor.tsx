'use client';

import { useId, useRef, useState } from 'react';
import {
  CONDITION_LABELS,
  CONDITION_OPS,
  acceptsJsonValue,
  casesFromValue,
  conditionsFromValue,
  defaultValue,
  kindOfValue,
  opNeedsValue,
  parseValueText,
  valueKindsFor,
  withOp,
  type Condition,
  type ConditionOp,
  type SwitchCase,
  type ValueKind,
} from '@/lib/canvas/editors';
import { jsonText } from '@/lib/canvas/form-schema';
import type { CanvasIssue } from '@/lib/canvas/types';
import { Button, IconButton } from '@/components/ui/Button';
import { FieldIssues } from './FieldIssues';
import s from './editors.module.css';
import { useReportInvalid } from './validity';

const KIND_LABELS: Record<ValueKind, string> = {
  text: 'Text',
  number: 'Number',
  boolean: 'Yes/no',
  json: 'JSON',
};

/** Stable keys for a list whose length changes (rows keep their local text when one is removed). */
function useKeys(length: number) {
  const next = useRef(0);
  const fresh = (n: number) => Array.from({ length: n }, () => next.current++);
  const [keys, setKeys] = useState<number[]>(() => fresh(length));
  // The list changed from outside (another step selected, a template applied): give it new keys once.
  let current = keys;
  if (keys.length !== length) {
    current = fresh(length);
    setKeys(current);
  }
  return {
    keys: current,
    add: () => setKeys([...current, next.current++]),
    remove: (i: number) => setKeys(current.filter((_, n) => n !== i)),
  };
}

/** A value box typed by kind. Text typed here that is not valid for the kind is kept, not committed. */
function ValueInput({
  id,
  op,
  kind,
  value,
  onCommit,
}: {
  id: string;
  op: ConditionOp;
  kind: ValueKind;
  value: unknown;
  onCommit: (v: unknown) => void;
}) {
  const [text, setText] = useState(() =>
    kind === 'json' ? (jsonText(value) || '[]').replace(/\s*\n\s*/g, ' ') : String(value ?? ''),
  );
  const [bad, setBad] = useState(false);
  useReportInvalid(id, bad);

  if (kind === 'boolean') {
    return (
      <select
        id={id}
        aria-label="Value"
        value={value === false ? 'false' : 'true'}
        onChange={(e) => onCommit(e.target.value === 'true')}
      >
        <option value="true">Yes (true)</option>
        <option value="false">No (false)</option>
      </select>
    );
  }
  const isList = op === 'in' || op === 'nin';
  const hint =
    kind === 'number'
      ? 'Enter a number.'
      : isList
        ? 'Enter a JSON list, for example ["a", "b"].'
        : 'Enter valid JSON, for example null.';
  return (
    <>
      <input
        id={id}
        type="text"
        aria-label="Value"
        inputMode={kind === 'number' ? 'decimal' : undefined}
        className={kind === 'json' ? s.code : undefined}
        value={text}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parseValueText(kind, e.target.value);
          const ok =
            kind === 'text' || (parsed !== undefined && (kind !== 'json' || acceptsJsonValue(op, parsed)));
          if (ok) {
            setBad(false);
            onCommit(parsed);
          } else setBad(true);
        }}
      />
      {bad && (
        <span className={s.error} role="alert">
          {hint}
        </span>
      )}
    </>
  );
}

function ConditionRow({
  id,
  cond,
  onChange,
  onRemove,
}: {
  id: string;
  cond: Condition;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const kinds = valueKindsFor(cond.op);
  const kind: ValueKind = kinds.includes(kindOfValue(cond.value))
    ? kindOfValue(cond.value)
    : (kinds[0] ?? 'text');
  return (
    <li className={s.row}>
      <div className={s.cell}>
        <label htmlFor={`${id}-path`}>Field path</label>
        <input
          id={`${id}-path`}
          type="text"
          value={cond.path}
          placeholder="e.g. status"
          onChange={(e) => onChange({ ...cond, path: e.target.value })}
        />
      </div>
      <div className={s.cell}>
        <label htmlFor={`${id}-op`}>Operator</label>
        <select
          id={`${id}-op`}
          value={cond.op}
          onChange={(e) => onChange(withOp(cond, e.target.value as ConditionOp))}
        >
          {CONDITION_OPS.map((op) => (
            <option key={op} value={op}>
              {CONDITION_LABELS[op]}
            </option>
          ))}
        </select>
      </div>
      {opNeedsValue(cond.op) && (
        <>
          {kinds.length > 1 && (
            <div className={s.cell}>
              <label htmlFor={`${id}-kind`}>Value type</label>
              <select
                id={`${id}-kind`}
                value={kind}
                onChange={(e) =>
                  onChange({ ...cond, value: defaultValue(cond.op, e.target.value as ValueKind) })
                }
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className={s.cell}>
            <label htmlFor={`${id}-value`}>Value</label>
            <ValueInput
              key={`${cond.op}:${kind}`}
              id={`${id}-value`}
              op={cond.op}
              kind={kind}
              value={cond.value}
              onCommit={(value) => onChange({ ...cond, value })}
            />
          </div>
        </>
      )}
      <div className={s.rowActions}>
        <IconButton label={`Remove condition on ${cond.path || 'blank field'}`} icon="x" onClick={onRemove} />
      </div>
    </li>
  );
}

/** Conditions list for Filter, If and each Switch case. A row is `{ path, op, value? }`. */
export function ConditionsEditor({
  value,
  onChange,
  issues,
  label = 'Conditions',
}: {
  value: unknown;
  onChange: (next: Condition[]) => void;
  issues: CanvasIssue[];
  label?: string;
}) {
  const base = useId();
  const conditions = conditionsFromValue(value);
  const { keys, add, remove } = useKeys(conditions.length);
  return (
    <div className={s.field} role="group" aria-label={label}>
      <span className={s.legend}>{label}</span>
      {conditions.length === 0 && <p className={s.empty}>No conditions yet.</p>}
      <ul className={s.rows}>
        {conditions.map((c, i) => (
          <ConditionRow
            key={keys[i]}
            id={`${base}-${keys[i]}`}
            cond={c}
            onChange={(next) => onChange(conditions.map((x, n) => (n === i ? next : x)))}
            onRemove={() => {
              remove(i);
              onChange(conditions.filter((_, n) => n !== i));
            }}
          />
        ))}
      </ul>
      <FieldIssues issues={issues} />
      <div>
        <Button
          size="sm"
          onClick={() => {
            add();
            onChange([...conditions, { path: '', op: 'eq', value: '' }]);
          }}
        >
          Add condition
        </Button>
      </div>
    </div>
  );
}

/** Switch cases: a branch name plus conditions that must all match. */
export function SwitchCasesEditor({
  value,
  onChange,
  issues,
}: {
  value: unknown;
  onChange: (next: SwitchCase[]) => void;
  issues: CanvasIssue[];
}) {
  const base = useId();
  const cases = casesFromValue(value);
  const { keys, add, remove } = useKeys(cases.length);
  const set = (i: number, next: SwitchCase) => onChange(cases.map((c, n) => (n === i ? next : c)));
  return (
    <div className={s.field} role="group" aria-label="Cases">
      <span className={s.legend}>Cases</span>
      <p className={s.help}>
        A case matches when all of its conditions match. Cases are checked in order. You can limit a
        connection leaving this step to one branch.
      </p>
      {cases.length === 0 && <p className={s.empty}>No cases yet.</p>}
      <ul className={s.rows}>
        {cases.map((c, i) => {
          const id = `${base}-${keys[i]}`;
          return (
            <li key={keys[i]} className={s.group}>
              <div className={s.cell}>
                <label htmlFor={`${id}-branch`}>Branch name</label>
                <input
                  id={`${id}-branch`}
                  type="text"
                  value={c.branch}
                  onChange={(e) => set(i, { ...c, branch: e.target.value })}
                />
              </div>
              <div className={s.nested}>
                <ConditionsEditor
                  label={`Conditions for ${c.branch || 'this case'}`}
                  value={c.conditions}
                  issues={[]}
                  onChange={(conditions) => set(i, { ...c, conditions })}
                />
              </div>
              <div className={s.rowActions}>
                <IconButton
                  label={`Remove case ${c.branch || i + 1}`}
                  icon="x"
                  onClick={() => {
                    remove(i);
                    onChange(cases.filter((_, n) => n !== i));
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>
      <FieldIssues issues={issues} />
      <div>
        <Button
          size="sm"
          onClick={() => {
            add();
            onChange([...cases, { branch: '', conditions: [{ path: '', op: 'eq', value: '' }] }]);
          }}
        >
          Add case
        </Button>
      </div>
    </div>
  );
}
