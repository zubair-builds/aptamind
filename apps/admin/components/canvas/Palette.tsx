'use client';

import { paletteGroups } from '@/lib/canvas/palette';
import type { CanvasCapability, CanvasStage } from '@/lib/canvas/types';
import s from './canvas.module.css';

const STAGE_LABELS: Record<CanvasStage, string> = {
  connect: 'Connect',
  understand: 'Understand',
  enrich: 'Enrich',
  act: 'Act',
  control: 'Control',
};

/** Steps the server offers (`GET /api/canvas/capabilities`), curated and grouped by stage. */
export function Palette({
  capabilities,
  onAdd,
}: {
  capabilities: CanvasCapability[];
  onAdd: (capability: CanvasCapability) => void;
}) {
  const groups = paletteGroups(capabilities);
  return (
    <nav className={s.palette} aria-label="Steps">
      <h2 className={s.paletteTitle}>Steps</h2>
      {groups.length === 0 && <p className={s.hint}>No steps available.</p>}
      {groups.map((g) => (
        <section key={g.stage} aria-labelledby={`palette-${g.stage}`}>
          <h3 id={`palette-${g.stage}`} className={s.stageHeading}>
            {STAGE_LABELS[g.stage]}
          </h3>
          {g.items.map((c) => (
            <button
              key={c.key}
              type="button"
              className={s.paletteItem}
              onClick={() => onAdd(c)}
              aria-label={`Add step: ${c.title}`}
              title={c.description}
            >
              {c.title}
              <small>{c.type}</small>
            </button>
          ))}
        </section>
      ))}
    </nav>
  );
}
