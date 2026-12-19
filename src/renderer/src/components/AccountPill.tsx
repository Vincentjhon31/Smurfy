// The account in use and how much of its plan is used. In the top bar; opens Accounts.
import { futureTime } from '@/lib/format';
import { accountFor, accountName, tightest, useAccounts, useDefaultProvider, windowName } from '@/stores/ai';
import { useApp } from '@/stores/app';
import { Lamp } from './ui';

export function AccountPill() {
  const accounts = useAccounts();
  const navigate = useApp((s) => s.navigate);
  const fallback = useDefaultProvider();
  const conversation = useApp((s) => {
    const { route } = s;
    return route.name === 'conversation' ? s.recent.find((c) => c.id === route.id) : undefined;
  });
  const account = accountFor(accounts, conversation?.providerId ?? fallback, conversation?.accountId ?? null);
  if (!account) return null;

  const usage = tightest(account);
  const high = usage !== undefined && usage.utilization >= 0.8;
  const needsYou = account.status === 'signed-out' || account.limitedUntil !== null;
  const title = [
    account.identity,
    account.status === 'signed-out' ? 'Signed out' : null,
    account.limitedUntil ? `Limit reached. Resets ${futureTime(account.limitedUntil)}.` : null,
    ...account.usage.map((w) => `${windowName(w)}: ${Math.round(w.utilization * 100)}% used`),
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'accounts' })}
      title={title}
      aria-label={`Account: ${accountName(account, accounts)}`}
      className="no-drag flex h-7 max-w-52 items-center gap-2 rounded-[var(--radius-control)] px-2 text-small text-muted transition-colors hover:bg-hover hover:text-text"
    >
      <Lamp state={needsYou ? 'needs-you' : account.status === 'connected' ? 'done' : 'off'} />
      <span className="truncate">{accountName(account, accounts)}</span>
      {usage && <span className={`tabular-nums ${high ? 'text-attention' : 'text-faint'}`}>{Math.round(usage.utilization * 100)}%</span>}
    </button>
  );
}
