'use client';

import { useEffect, useRef, useState } from 'react';
import { jsonText, parseJsonText } from '@/lib/canvas/form-schema';
import type { CanvasIssue } from '@/lib/canvas/types';
import { FieldIssues, hasError } from './FieldIssues';
import s from './editors.module.css';
import { useReportInvalid } from './validity';

const keyOf = (v: unknown): string => JSON.stringify(v) ?? '';

/**
 * Raw JSON editor: the fallback for anything the typed fields cannot express. A value is committed on
 * every change while the text parses; invalid text is kept (not committed) and flagged. Empty text
 * clears the value. The server's validate endpoint stays the authority.
 */
export function JsonField({
  id,
  label,
  value,
  onChange,
  issues = [],
  help,
}: {
  id: string;
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  issues?: CanvasIssue[];
  help?: string;
}) {
  const [text, setText] = useState(() => jsonText(value));
  const [parseError, setParseError] = useState<string | null>(null);
  const committed = useRef(keyOf(value));

  useEffect(() => {
    // Take a value that changed from outside; leave text alone while the user is mid-typing.
    if (keyOf(value) !== committed.current) {
      committed.current = keyOf(value);
      setText(jsonText(value));
      setParseError(null);
    }
  }, [value]);

  const edit = (next: string) => {
    setText(next);
    const parsed = parseJsonText(next);
    if (!parsed.ok) {
      setParseError(parsed.message);
      return;
    }
    setParseError(null);
    committed.current = keyOf(parsed.value);
    onChange(parsed.value);
  };

  useReportInvalid(id, parseError !== null);
  const invalid = parseError !== null || hasError(issues);
  const errId = `${id}-error`;
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className={s.code}
        rows={Math.min(12, Math.max(3, text.split('\n').length))}
        spellCheck={false}
        value={text}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errId : undefined}
        onChange={(e) => edit(e.target.value)}
      />
      {help && <p className={s.help}>{help}</p>}
      {parseError && (
        <p id={errId} className={s.error} role="alert">
          Not valid JSON: {parseError}
        </p>
      )}
      <FieldIssues issues={issues} id={parseError ? undefined : errId} />
    </div>
  );
}
