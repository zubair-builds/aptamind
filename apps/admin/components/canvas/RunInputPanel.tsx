'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  RUN_INPUT_TYPES,
  RUN_INPUT_TYPE_LABELS,
  runInputProblems,
  type RunInputRow,
  type RunInputType,
} from '@/lib/canvas/start';
import { Button, IconButton } from '@/components/ui/Button';
import b from './bindings.module.css';
import s from './editors.module.css';

interface Keyed {
  uid: number;
  row: RunInputRow;
}
const keyOf = (v: unknown): string => JSON.stringify(v) ?? '';

/**
 * The values the workflow takes when it starts (the Start node's run input). Each named row becomes a
 * field of the run form and a `run.input.<name>` source for the steps. Blank rows are kept while
 * editing; the canvas ignores rows without a name.
 */
export function RunInputPanel({
  rows: value,
  onChange,
}: {
  rows: RunInputRow[];
  onChange: (next: RunInputRow[]) => void;
}) {
  const base = useId();
  const nextUid = useRef(0);
  const keyed = (rs: RunInputRow[]): Keyed[] => rs.map((row) => ({ uid: nextUid.current++, row }));
  const [rows, setRows] = useState<Keyed[]>(() => keyed(value));

  useEffect(() => {
    // Resync only when the rows changed from outside (not from our own edits).
    if (keyOf(rows.map((r) => r.row)) !== keyOf(value)) setRows(keyed(value));
  }, [value]);

  const commit = (next: Keyed[]) => {
    setRows(next);
    onChange(next.map((r) => r.row));
  };
  const patch = (uid: number, p: Partial<RunInputRow>) =>
    commit(rows.map((r) => (r.uid === uid ? { ...r, row: { ...r.row, ...p } } : r)));

  const { duplicates, invalid } = runInputProblems(rows.map((r) => r.row));

  return (
    <fieldset className={s.group}>
      <legend className={s.legend}>Run input</legend>
      <p className={s.help}>
        Steps can use these values as Run input. Each input becomes a field of the run form.
      </p>
      {rows.length === 0 ? (
        <p className={s.empty}>
          No run input yet. Add the values this workflow needs when it starts, such as a web address.
        </p>
      ) : (
        <ul className={s.rows}>
          {rows.map(({ uid, row }) => {
            const id = `${base}-${uid}`;
            return (
              <li key={uid} className={b.runRow}>
                <div className={s.cell}>
                  <label htmlFor={`${id}-name`}>Name</label>
                  <input
                    id={`${id}-name`}
                    type="text"
                    value={row.name}
                    placeholder="e.g. url"
                    onChange={(e) => patch(uid, { name: e.target.value.trim() })}
                  />
                </div>
                <div className={s.cell}>
                  <label htmlFor={`${id}-type`}>Type</label>
                  <select
                    id={`${id}-type`}
                    value={row.type}
                    onChange={(e) => patch(uid, { type: e.target.value as RunInputType })}
                  >
                    {RUN_INPUT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {RUN_INPUT_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={`${s.cell} ${s.rowWide}`}>
                  <label htmlFor={`${id}-description`}>Description</label>
                  <input
                    id={`${id}-description`}
                    type="text"
                    value={row.description ?? ''}
                    onChange={(e) =>
                      patch(
                        uid,
                        e.target.value === '' ? { description: undefined } : { description: e.target.value },
                      )
                    }
                  />
                </div>
                <label className={s.checkRow}>
                  <input
                    type="checkbox"
                    checked={row.required}
                    onChange={(e) => patch(uid, { required: e.target.checked })}
                  />
                  Required
                </label>
                <div className={s.rowActions}>
                  <IconButton
                    label={`Remove input ${row.name || 'blank row'}`}
                    icon="x"
                    onClick={() => commit(rows.filter((r) => r.uid !== uid))}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {duplicates.length > 0 && (
        <p className={s.error} role="alert">
          More than one input is named {duplicates.join(', ')}. Only the last is used.
        </p>
      )}
      {invalid.map((name) => (
        <p key={name} className={s.error} role="alert">
          "{name}" can't be used as a name. Use letters, numbers, _ or -, and start with a letter or _.
        </p>
      ))}
      <div>
        <Button
          size="sm"
          onClick={() => commit([...rows, ...keyed([{ name: '', type: 'string', required: false }])])}
        >
          Add input
        </Button>
      </div>
    </fieldset>
  );
}
