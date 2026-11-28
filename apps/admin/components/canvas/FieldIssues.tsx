import type { CanvasIssue } from '@/lib/canvas/types';
import s from './editors.module.css';

/** The server's messages for one field, shown under it. Errors are announced; warnings are quiet. */
export function FieldIssues({ issues, id }: { issues: CanvasIssue[]; id?: string }) {
  if (issues.length === 0) return null;
  return (
    <div id={id}>
      {issues.map((i, n) => (
        <p
          key={`${i.code}-${i.path}-${n}`}
          className={i.level === 'error' ? s.error : s.warn}
          role={i.level === 'error' ? 'alert' : undefined}
        >
          {i.message}
        </p>
      ))}
    </div>
  );
}

export const hasError = (issues: CanvasIssue[]): boolean => issues.some((i) => i.level === 'error');
