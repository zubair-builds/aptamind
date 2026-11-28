'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  TRANSFORMS,
  TRANSFORM_LABELS,
  duplicateTargets,
  mappingToRows,
  rowsToMapping,
  type MappingRow,
  type Transform,
} from '@/lib/canvas/editors';
import { jsonText, parseJsonText } from '@/lib/canvas/form-schema';
import type { CanvasIssue } from '@/lib/canvas/types';
import { Button, IconButton } from '@/components/ui/Button';
import { FieldIssues } from './FieldIssues';
import s from './editors.module.css';
import { useReportInvalid } from './validity';

interface Keyed {
  uid: number;
  row: MappingRow;
}

const keyOf = (v: unknown): string => JSON.stringify(v) ?? '';

function DefaultCell({
  id,
  value,
  onCommit,
}: {
  id: string;
  value: unknown;
  onCommit: (v: unknown) => void;
}) {
  const [text, setText] = useState(() => jsonText(value));
  const [bad, setBad] = useState(false);
  useReportInvalid(id, bad);
  return (
    <div className={s.cell}>
      <label htmlFor={id}>Default (JSON)</label>
      <input
        id={id}
        type="text"
        className={s.code}
        value={text}
        placeholder="none"
        aria-invalid={bad || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parseJsonText(e.target.value);
          setBad(!parsed.ok);
          if (parsed.ok) onCommit(parsed.value);
        }}
      />
      {bad && (
        <span className={s.error} role="alert">
          Not valid JSON. Use "text", a number, true, false or null.
        </span>
      )}
    </div>
  );
}

/**
 * Map Fields mapping: one row per output field (target) with its source path, optional transforms and a
 * default. A plain path stays a string in the config; transforms or a default make it an object.
 * Rows are kept locally so a blank row survives until it has a target.
 */
export function MapFieldsEditor({
  value,
  onChange,
  issues,
}: {
  value: unknown;
  onChange: (mapping: Record<string, unknown>) => void;
  issues: CanvasIssue[];
}) {
  const base = useId();
  const nextUid = useRef(0);
  const keyed = (rows: MappingRow[]): Keyed[] => rows.map((row) => ({ uid: nextUid.current++, row }));
  const [rows, setRows] = useState<Keyed[]>(() => keyed(mappingToRows(value)));

  useEffect(() => {
    // Resync only when the mapping changed from outside (not from our own edits).
    if (
      keyOf(rowsToMapping(rows.map((r) => r.row))) !== keyOf(value && typeof value === 'object' ? value : {})
    ) {
      setRows(keyed(mappingToRows(value)));
    }
  }, [value]);

  const commit = (next: Keyed[]) => {
    setRows(next);
    onChange(rowsToMapping(next.map((r) => r.row)));
  };
  const patch = (uid: number, p: Partial<MappingRow>) =>
    commit(rows.map((r) => (r.uid === uid ? { ...r, row: { ...r.row, ...p } } : r)));

  const dups = duplicateTargets(rows.map((r) => r.row));

  return (
    <div className={s.field}>
      <span className={s.legend}>Field mapping</span>
      {rows.length === 0 ? (
        <p className={s.empty}>
          No fields mapped yet. Add a mapping to choose which fields to keep and what to call them.
        </p>
      ) : (
        <ul className={s.rows}>
          {rows.map(({ uid, row }) => {
            const id = `${base}-${uid}`;
            return (
              <li key={uid} className={s.row}>
                <div className={s.cell}>
                  <label htmlFor={`${id}-target`}>Target field</label>
                  <input
                    id={`${id}-target`}
                    type="text"
                    value={row.target}
                    onChange={(e) => patch(uid, { target: e.target.value })}
                  />
                </div>
                <div className={s.cell}>
                  <label htmlFor={`${id}-path`}>Source path</label>
                  <input
                    id={`${id}-path`}
                    type="text"
                    value={row.path}
                    placeholder="e.g. address.city"
                    onChange={(e) => patch(uid, { path: e.target.value })}
                  />
                </div>
                <details className={`${s.details} ${s.rowWide}`}>
                  <summary>Transforms ({row.transforms.length})</summary>
                  <div className={s.checkGroup} role="group" aria-label="Transforms">
                    {TRANSFORMS.map((t: Transform) => (
                      <label key={t}>
                        <input
                          type="checkbox"
                          checked={row.transforms.includes(t)}
                          onChange={(e) =>
                            patch(uid, {
                              transforms: e.target.checked
                                ? [...row.transforms, t]
                                : row.transforms.filter((x) => x !== t),
                            })
                          }
                        />
                        {TRANSFORM_LABELS[t]}
                      </label>
                    ))}
                  </div>
                  {row.transforms.length > 1 && (
                    <p className={s.help}>
                      Applied in this order: {row.transforms.map((t) => TRANSFORM_LABELS[t]).join(', ')}.
                    </p>
                  )}
                </details>
                <div className={s.rowWide}>
                  <DefaultCell
                    id={`${id}-default`}
                    value={row.default}
                    onCommit={(v) => patch(uid, { default: v })}
                  />
                </div>
                <div className={s.rowActions}>
                  <IconButton
                    label={`Remove mapping for ${row.target || 'blank row'}`}
                    icon="x"
                    onClick={() => commit(rows.filter((r) => r.uid !== uid))}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {dups.length > 0 && (
        <p className={s.error} role="alert">
          More than one row maps to {dups.join(', ')}. Only the last one is used.
        </p>
      )}
      <FieldIssues issues={issues} />
      <div>
        <Button
          size="sm"
          onClick={() => commit([...rows, ...keyed([{ target: '', path: '', transforms: [] }])])}
        >
          Add mapping
        </Button>
      </div>
    </div>
  );
}
