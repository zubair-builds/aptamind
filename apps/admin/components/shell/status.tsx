import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { apiRequest } from '@/lib/api';
import { fmtNum } from '@/lib/format';
import { describeHealth, getApiHealth, HEALTH_LABEL, HEALTH_SHORT } from '@/lib/health';
import { authEnabled } from '@/lib/basic-auth';
import { HealthNoticeReset, HealthStrip } from './HealthStrip';
import s from './Shell.module.css';

/**
 * Open review items waiting for an operator (the only sidebar count: calm, one small request).
 * Renders nothing on error or when the queue is empty, so the nav never breaks.
 */
export async function ReviewCount() {
  const res = await apiRequest<{ total: number }>('/api/review', {
    query: { status: 'open', limit: 1 },
    timeoutMs: 3000,
  });
  if (!res.ok || res.data.total === 0) return null;
  return (
    <span className={s.countAttention}>
      {fmtNum(res.data.total)}
      <span className="sr-only"> open</span>
    </span>
  );
}

/** Health dot next to "System status"; the state is also spelled out when it is not ready. */
export async function HealthDot() {
  const { state } = await getApiHealth();
  return (
    <span className={s.health} data-state={state} title={HEALTH_LABEL[state]}>
      <span className={s.healthDot} aria-hidden="true" />
      {state === 'ready' ? (
        <span className="sr-only">{HEALTH_LABEL[state]}</span>
      ) : (
        <span className={s.healthText}>
          {HEALTH_SHORT[state]}
          <span className="sr-only"> ({HEALTH_LABEL[state]})</span>
        </span>
      )}
    </span>
  );
}

/**
 * One calm shell-level strip while a dependency is down: impact in plain words, a retry, a link to
 * System status for the technical detail, and (outside production) a collapsed local-setup hint.
 */
export async function HealthNotice() {
  const description = describeHealth(await getApiHealth());
  if (!description) return <HealthNoticeReset />;
  const showDevHints = process.env.NODE_ENV !== 'production';
  return (
    <HealthStrip
      signature={description.signature}
      headline={description.headline}
      detail={description.detail}
      devHints={showDevHints ? description.devHints : []}
    />
  );
}

/** Always-visible security marker: reflects whether basic auth (ADMIN_PASSWORD) is enforced. */
export function AuthChip() {
  if (authEnabled()) {
    return (
      <Link href="/settings/system#access" className={s.chip} title="Google sign-in is enabled">
        <Icon name="lock" size={14} />
        <span>Google sign-in</span>
      </Link>
    );
  }
  const protectedByPassword = Boolean(process.env.ADMIN_PASSWORD);
  const label = protectedByPassword ? 'Internal · password protected' : 'Internal · no auth';
  const detail = protectedByPassword
    ? 'internal operations tool protected by a shared password (HTTP basic auth)'
    : 'internal operations tool without authentication (ADMIN_PASSWORD unset), do not expose publicly';
  return (
    <Link href="/settings/system#access" className={s.chip} title={detail}>
      <Icon name={protectedByPassword ? 'lock' : 'lock-open'} size={14} />
      <span>{label}</span>
      <span className="sr-only">: {detail}</span>
    </Link>
  );
}
