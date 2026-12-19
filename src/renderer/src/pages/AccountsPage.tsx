import { ExternalLink, LogIn, LogOut, MoreHorizontal, Pencil, Plus, RefreshCw, Star, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Account, ProviderId, ProviderInfo, SignInUpdate } from '@shared/types';
import { call } from '@/lib/api';
import { futureTime } from '@/lib/format';
import { loadProviders, useAi, windowName } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { Button, IconButton, Lamp, Menu, Tag, type LampState, type MenuItem } from '@/components/ui';

/** What differs between providers on this page. */
const about: Record<ProviderId, { install: string; intro: string; guide: string; guideName: string; site: string; terms: string }> = {
  'claude-code': {
    intro: "Claude Code isn't on this computer yet",
    install: 'irm https://claude.ai/install.ps1 | iex',
    guide: 'https://code.claude.com/docs/en/setup',
    guideName: "Anthropic's setup guide",
    site: 'claude.ai',
    terms: "Plan limits assume normal use by one person, and using several personal plans just to get around them may break Anthropic's terms.",
  },
  copilot: {
    intro: "GitHub Copilot CLI isn't on this computer. It is optional.",
    install: 'npm install -g @github/copilot',
    guide: 'https://docs.github.com/copilot/how-tos/copilot-cli',
    guideName: "GitHub's guide",
    site: 'github.com',
    terms: "GitHub's terms allow one free account per person, and a login may not be shared.",
  },
  codex: {
    intro: "Codex, OpenAI's program that Smurfy uses to talk with ChatGPT, isn't on this computer. It is optional.",
    install: 'npm install -g @openai/codex',
    guide: 'https://help.openai.com/en/articles/11369540-using-codex-cli',
    guideName: "OpenAI's guide",
    site: 'chatgpt.com',
    terms: "OpenAI's terms don't allow sharing an account, and usage limits depend on your ChatGPT plan.",
  },
};

export function AccountsPage() {
  const providers = useAi((s) => s.providers);
  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-16">
      <h1 className="text-display font-semibold tracking-[-0.015em]">Accounts</h1>
      <p className="mt-1.5 max-w-[68ch] text-muted">
        Smurfy works with the AI tools installed on this computer. Each tool signs in by itself and keeps its own password or token. Smurfy never sees them.
      </p>
      {providers === null ? <p className="mt-8 text-muted">Looking for your AI tools…</p> : providers.map((p) => <ProviderSection key={p.id} provider={p} />)}
    </div>
  );
}

function ProviderSection({ provider }: { provider: ProviderInfo }) {
  const [checking, setChecking] = useState(false);
  const { prompt } = useApp.getState();
  const { installation } = provider;
  const ready = installation.state === 'ready';

  async function check() {
    setChecking(true);
    await loadProviders(true);
    setChecking(false);
  }

  async function add() {
    const label = await prompt({ title: `Add a ${provider.name} account`, label: 'A name to tell it apart, such as Work or Personal', confirmLabel: 'Add and sign in' });
    if (!label) return;
    const account = await attempt(() => call('accounts.add', { providerId: provider.id, label }));
    if (account) await attempt(() => call('accounts.signIn', { id: account.id, method: 'browser' }));
  }

  return (
    <section className="mt-9" aria-labelledby={`provider-${provider.id}`}>
      <header className="mb-3 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 id={`provider-${provider.id}`} className="text-title font-semibold">
            {provider.name}
          </h2>
          {installation.version && (
            <p className="truncate text-small text-faint" title={installation.path ?? undefined}>
              Version {installation.version}
            </p>
          )}
        </div>
        <Button size="sm" variant="ghost" icon={<RefreshCw size={13} className={checking ? 'animate-spin' : ''} />} onClick={() => void check()} disabled={checking}>
          {checking ? 'Checking…' : 'Check again'}
        </Button>
        {ready && (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => void add()}>
            Add account
          </Button>
        )}
      </header>

      {installation.state === 'missing' && <InstallHelp providerId={provider.id} />}
      {installation.problem && <p className="mb-3 rounded-[var(--radius-control)] bg-attention-soft px-3.5 py-2.5 text-body">{installation.problem}</p>}

      {provider.accounts.length > 0 && (
        <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-raised">
          {provider.accounts.map((a) => (
            <AccountRow key={a.id} account={a} ready={ready} />
          ))}
        </ul>
      )}

      {provider.accounts.length > 1 && <AutoSwitch accounts={provider.accounts} />}
    </section>
  );
}

/** Off unless the user includes accounts. Per account, so a work conversation can't move to a personal account by surprise. */
function AutoSwitch({ accounts }: { accounts: Account[] }) {
  const included = accounts.filter((a) => a.autoSwitch).length;
  return (
    <fieldset className="mt-8">
      <legend className="text-lead font-semibold">When an account reaches its plan limit</legend>
      <p className="mt-1 max-w-[72ch] text-muted">
        Smurfy stops and asks you what to do. If you include two or more accounts here, it moves the conversation to another included account by itself, hands over the
        unfinished work, and continues with the same permissions.
      </p>
      <div className="mt-3 flex flex-col gap-2">
        {accounts.map((a) => (
          <label key={a.id} className="flex w-fit items-center gap-2.5">
            <input
              type="checkbox"
              checked={a.autoSwitch}
              onChange={(e) => {
                const enabled = e.target.checked;
                void attempt(() => call('accounts.setAutoSwitch', { id: a.id, enabled }));
              }}
              className="size-4 accent-[var(--accent)]"
            />
            {a.label}
            {a.identity && <span className="text-small text-muted">{a.identity}</span>}
          </label>
        ))}
      </div>
      <p className="mt-3 text-small font-medium" role="status">
        {included === 0 ? 'Automatic switching is off.' : included === 1 ? 'Include one more account to turn automatic switching on.' : `Automatic switching is on between ${included} accounts.`}
      </p>
      <p className="mt-1 max-w-[72ch] text-small text-muted">
        Only include accounts you are entitled to use separately, such as a personal plan and a work seat. {about[accounts[0]!.providerId].terms}
      </p>
    </fieldset>
  );
}

function InstallHelp({ providerId }: { providerId: ProviderId }) {
  const { intro, install, guide, guideName } = about[providerId];
  return (
    <div className="mb-3 rounded-[var(--radius-panel)] border border-line bg-raised px-4 py-3.5">
      <p className="font-medium">{intro}</p>
      <p className="mt-1 text-muted">Install it, then choose Check again. In PowerShell:</p>
      <code className="selectable mt-2 block rounded-[var(--radius-control)] bg-sunken px-3 py-2 font-mono text-small">{install}</code>
      <a href={guide} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-small font-medium text-accent-strong hover:underline">
        {guideName} <ExternalLink size={12} />
      </a>
    </div>
  );
}

function lampOf(a: Account): LampState {
  if (a.status === 'error') return 'failed';
  if (a.status === 'signed-out' || a.limitedUntil) return 'needs-you';
  return a.status === 'connected' ? 'done' : 'off';
}

function AccountRow({ account: a, ready }: { account: Account; ready: boolean }) {
  const signIn = useAi((s) => s.signIns[a.id]);
  const { prompt, confirm, toast } = useApp.getState();

  const start = (method: 'browser' | 'terminal') => attempt(() => call('accounts.signIn', { id: a.id, method }));

  async function rename() {
    const label = await prompt({ title: 'Rename account', label: 'Name', initial: a.label, confirmLabel: 'Rename' });
    if (label && label !== a.label) await attempt(() => call('accounts.rename', { id: a.id, label }));
  }

  async function remove() {
    const ok = await confirm({
      title: `Remove “${a.label}”?`,
      body: a.providerId === 'copilot' ? "Smurfy deletes its folder. To also take back its access, open github.com, Settings, Applications. Conversations stay, and use the default account from their next message. This can't be undone, but you can add the account again." : "Smurfy signs out of it and deletes its folder. Conversations stay, and use the default account from their next message. This can't be undone, but you can add the account again.",
      confirmLabel: 'Remove account',
      danger: true,
    });
    if (!ok) return;
    const done = await attempt(async () => {
      await call('accounts.remove', { id: a.id });
      return true;
    });
    if (done) toast(`Removed “${a.label}”`);
  }

  const items: (MenuItem | 'separator')[] = [
    { label: 'Rename…', icon: <Pencil size={14} />, onSelect: () => void rename() },
    { label: 'Make default', icon: <Star size={14} />, disabled: a.isDefault, onSelect: () => void attempt(() => call('accounts.setDefault', { id: a.id })) },
    ...(a.kind === 'profile'
      ? ([
          ...(a.status === 'connected'
            ? [
                { label: 'Sign in again…', icon: <LogIn size={14} />, onSelect: () => void start('browser') },
                ...(a.providerId === 'copilot' ? [] : [{ label: 'Sign out', icon: <LogOut size={14} />, onSelect: () => void attempt(() => call('accounts.signOut', { id: a.id })) }]), // Copilot has no command for it
              ]
            : []),
          'separator',
          { label: 'Remove…', icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() },
        ] as (MenuItem | 'separator')[])
      : []),
  ];

  return (
    <li className="px-4 py-3.5" aria-label={a.label}>
      <div className="flex items-center gap-3">
        <Lamp state={signIn ? 'working' : lampOf(a)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{a.label}</span>
            {a.isDefault && <Tag tone="accent">Default</Tag>}
            {a.plan && <Tag>{a.plan.charAt(0).toUpperCase() + a.plan.slice(1)}</Tag>}
          </div>
          <p className="truncate text-small text-muted">{describe(a)}</p>
        </div>
        {a.usage.length > 0 && !signIn && <UsageBars account={a} />}
        {a.status === 'signed-out' && !signIn && (
          <Button size="sm" variant="primary" icon={<LogIn size={14} />} disabled={!ready} onClick={() => void start('browser')}>
            Sign in
          </Button>
        )}
        <Menu
          items={items}
          trigger={(toggle) => (
            <IconButton label={`Actions for ${a.label}`} size="sm" onClick={toggle}>
              <MoreHorizontal size={15} />
            </IconButton>
          )}
        />
      </div>
      {a.statusDetail && !signIn && <p className="mt-2 ml-5 text-small text-attention">{a.statusDetail} {a.kind === 'profile' && a.status === 'connected' && `To use a different one, sign out of ${about[a.providerId].site} in your browser, then choose Sign in again.`}</p>}
      {signIn && <SignInProgress account={a} signIn={signIn} onTerminal={() => void start('terminal')} />}
    </li>
  );
}

const toolName: Record<ProviderId, string> = { 'claude-code': 'Claude Code', copilot: 'Copilot', codex: 'Codex' };

function describe(a: Account): string {
  if (a.limitedUntil) return `Limit reached. Resets ${futureTime(a.limitedUntil)}.`;
  if (a.status === 'signed-out') return a.kind === 'system' ? `Signed out. Shared with ${toolName[a.providerId]} in your own terminal.` : 'Signed out';
  if (a.status === 'unknown') return 'Checking…';
  const who = a.identity ?? (a.status === 'error' ? 'Status unknown' : 'Signed in');
  return a.kind === 'system' ? `${who}, shared with ${toolName[a.providerId]} in your own terminal` : who;
}

function SignInProgress({ account, signIn, onTerminal }: { account: Account; signIn: SignInUpdate; onTerminal: () => void }) {
  return (
    <div className="mt-3 ml-5 rounded-[var(--radius-control)] bg-accent-soft px-3.5 py-3" role="status">
      <p className="font-medium">{signIn.message ?? (signIn.phase === 'starting' ? 'Opening your browser…' : 'Finish signing in in your browser')}</p>
      <p className="mt-0.5 max-w-[64ch] text-small text-muted">
        If the browser signs you straight in to an account you already added, sign out of {about[account.providerId].site} there first, then try again.
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {signIn.canReopenPage && (
          <>
            <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => void attempt(() => call('accounts.reopenSignInPage', { id: account.id }))}>
              Open the page again
            </Button>
            <Button size="sm" onClick={onTerminal} title="Use this if the browser can't finish">
              Use a terminal window
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={() => void attempt(() => call('accounts.cancelSignIn', { id: account.id }))}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function UsageBars({ account }: { account: Account }) {
  return (
    <dl className="flex flex-none gap-5">
      {account.usage.map((w) => {
        const percent = Math.round(w.utilization * 100);
        return (
          <div key={w.id} className="w-32" title={w.resetsAt ? `Resets ${futureTime(w.resetsAt)}` : undefined}>
            <div className="flex justify-between text-caption">
              <dt className="text-faint">{windowName(w)}</dt>
              <dd className={`tabular-nums ${percent >= 80 ? 'text-attention' : 'text-muted'}`}>{percent}%</dd>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken">
              <div className={`h-full rounded-full ${percent >= 80 ? 'bg-attention' : 'bg-accent'}`} style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} />
            </div>
          </div>
        );
      })}
    </dl>
  );
}
