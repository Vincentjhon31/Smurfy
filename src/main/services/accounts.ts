// Accounts for each provider. An account is a label and a config folder; the provider's own program keeps the sign-in.
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Account, ProviderId, ProviderInfo, SignInUpdate, UsageWindow } from '@shared/types';
import { conversations, providerAccounts } from '../db/schema';
import type { ProviderRegistry } from '../providers/registry';
import type { AccountContext, SignInHandle } from '../providers/types';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import { isInside } from './paths';

type Row = typeof providerAccounts.$inferSelect;

const TERMINAL_POLL_MS = 3000;
const TERMINAL_WAIT_MS = 10 * 60 * 1000;

interface PendingSignIn {
  handle: SignInHandle | null;
  page: string | null;
  cancelled: boolean;
}

export function createAccountService(ctx: ServiceContext, activity: ActivityService, registry: ProviderRegistry, accountsRoot: string) {
  const { db } = ctx;
  const pending = new Map<string, PendingSignIn>();

  const changed = () => ctx.emit('accounts.changed', {});
  for (const a of registry.values()) a.onModels?.(changed);
  const announce = (update: SignInUpdate) => ctx.emit('signin.changed', update);

  function adapter(providerId: string) {
    const found = registry.get(providerId as ProviderId);
    if (!found) throw new UserError('Smurfy no longer supports that AI provider.');
    return found;
  }

  function list(providerId?: ProviderId): Account[] {
    const query = db.select().from(providerAccounts);
    const rows = (providerId ? query.where(eq(providerAccounts.providerId, providerId)) : query)
      .orderBy(desc(providerAccounts.kind), asc(providerAccounts.createdAt)) // "system" sorts first
      .all();
    return rows.map(toAccount);
  }

  function row(id: string): Row {
    const found = db.select().from(providerAccounts).where(eq(providerAccounts.id, id)).get();
    if (!found) throw new UserError('That account no longer exists.');
    return found;
  }
  const get = (id: string): Account => toAccount(row(id));

  function patch(id: string, values: Partial<Row>): void {
    db.update(providerAccounts).set(values).where(eq(providerAccounts.id, id)).run();
  }

  /** The folder is always built from the accounts root, never read from the database as a full path. */
  function contextFor(id: string): AccountContext {
    const r = row(id);
    if (r.kind === 'system') return { id, kind: 'system', configDir: null };
    const root = resolve(accountsRoot, r.providerId);
    const configDir = resolve(root, r.profileDir ?? r.id);
    if (configDir === root || !isInside(root, configDir)) throw new UserError("That account's folder is not valid.");
    return { id, kind: 'profile', configDir };
  }

  /** Every provider with its installation state. Adds the computer's own sign-in as an account the first time. */
  async function providers(force = false): Promise<ProviderInfo[]> {
    return Promise.all(
      [...registry.values()].map(async (a) => {
        const installation = await a.detect(force);
        if (installation.state === 'ready' && !list(a.id).some((x) => x.kind === 'system')) {
          db.insert(providerAccounts)
            .values({ id: randomUUID(), providerId: a.id, label: 'This computer', kind: 'system', isDefault: list(a.id).length === 0 })
            .run();
        }
        return { id: a.id, name: a.name, installation, models: a.models, accounts: list(a.id) };
      }),
    );
  }

  async function check(id: string): Promise<Account> {
    const r = row(id);
    const result = await adapter(r.providerId).checkAccount(contextFor(id));
    if (!db.select({ id: providerAccounts.id }).from(providerAccounts).where(eq(providerAccounts.id, id)).get()) {
      throw new UserError('That account no longer exists.'); // removed while we were asking
    }
    const twin =
      result.status === 'connected' && result.identity
        ? list(r.providerId as ProviderId).find((x) => x.id !== id && x.identity === result.identity && x.plan === result.plan)
        : undefined;
    patch(id, {
      status: result.status,
      statusDetail: result.detail ?? (twin && r.kind === 'profile' ? `Signed in to the same account as “${twin.label}”.` : null),
      identity: result.identity,
      plan: result.plan,
      signInEndsAt: result.signInEndsAt,
      lastCheckedAt: Date.now(),
      ...(result.status === 'signed-out' ? { usage: '[]', usageAt: null, limitedUntil: null } : {}),
    });
    changed();
    return get(id);
  }

  /** Checks installation and every account. One failing account never stops the others. */
  async function refresh(force = false): Promise<ProviderInfo[]> {
    const before = await providers(force);
    await Promise.all(
      before
        .filter((p) => p.installation.state === 'ready')
        .flatMap((p) => p.accounts)
        .filter((a) => !pending.has(a.id))
        .map((a) => check(a.id).catch(() => undefined)),
    );
    return providers();
  }

  function requireFreeLabel(providerId: string, label: string, exceptId?: string): void {
    const taken = list(providerId as ProviderId).some((a) => a.id !== exceptId && a.label.toLowerCase() === label.toLowerCase());
    if (taken) throw new UserError(`You already have an account named “${label}”.`);
  }

  function add(providerId: ProviderId, label: string): Account {
    const a = adapter(providerId);
    requireFreeLabel(providerId, label);
    const id = randomUUID();
    db.insert(providerAccounts)
      .values({ id, providerId, label, kind: 'profile', profileDir: id, status: 'signed-out', isDefault: list(providerId).length === 0 })
      .run();
    activity.log('account.added', `Added ${a.name} account “${label}”`);
    changed();
    return get(id);
  }

  function rename(id: string, label: string): Account {
    requireFreeLabel(row(id).providerId, label, id);
    patch(id, { label });
    changed();
    return get(id);
  }

  function setDefault(id: string): Account {
    const r = row(id);
    ctx.sqlite.transaction(() => {
      db.update(providerAccounts).set({ isDefault: false }).where(eq(providerAccounts.providerId, r.providerId)).run();
      patch(id, { isDefault: true });
    })();
    activity.log('account.default', `“${r.label}” is now the default ${adapter(r.providerId).name} account`);
    changed();
    return get(id);
  }

  function setAutoSwitch(id: string, autoSwitch: boolean): Account {
    const { label } = row(id);
    patch(id, { autoSwitch });
    activity.log('account.auto-switch', autoSwitch ? `Included “${label}” in automatic switching` : `Took “${label}” out of automatic switching`);
    changed();
    return get(id);
  }

  async function remove(id: string): Promise<void> {
    const r = row(id);
    if (r.kind === 'system') throw new UserError("This is your computer's own sign-in, so it can't be removed here.");
    cancelSignIn(id);
    const context = contextFor(id);
    if (r.status === 'connected') await adapter(r.providerId).signOut(context).catch(() => undefined);
    // Retries because Windows may still hold files of a process that just ended.
    await rm(context.configDir!, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    ctx.sqlite.transaction(() => {
      db.update(conversations).set({ accountId: null }).where(eq(conversations.accountId, id)).run();
      db.delete(providerAccounts).where(eq(providerAccounts.id, id)).run();
      const next = list(r.providerId as ProviderId)[0];
      if (r.isDefault && next) patch(next.id, { isDefault: true });
    })();
    activity.log('account.removed', `Removed ${adapter(r.providerId).name} account “${r.label}”. Its conversations were kept.`);
    changed();
  }

  // ---- Signing in -------------------------------------------------------------------------------------------

  async function finishSignIn(id: string, entry: PendingSignIn, reported: { ok: boolean; message: string | null }): Promise<void> {
    if (pending.get(id) !== entry) return; // replaced by a newer attempt, or the account was removed
    pending.delete(id);
    if (entry.cancelled) {
      announce({ accountId: id, phase: 'cancelled', message: null, canReopenPage: false });
      return;
    }
    // The provider's own status decides, not the exit code of the sign-in.
    const account = await check(id).catch(() => null);
    if (account?.status === 'connected') {
      activity.log('account.connected', `Signed in to “${account.label}”${account.identity ? ` as ${account.identity}` : ''}`);
      announce({ accountId: id, phase: 'finished', message: account.statusDetail, canReopenPage: false });
    } else {
      announce({ accountId: id, phase: 'failed', message: reported.message ?? 'The sign-in ended before it was finished.', canReopenPage: false });
    }
  }

  async function signIn(id: string): Promise<void> {
    cancelSignIn(id);
    const r = row(id);
    const entry: PendingSignIn = { handle: null, page: null, cancelled: false };
    pending.set(id, entry);
    announce({ accountId: id, phase: 'starting', message: null, canReopenPage: false });
    try {
      entry.handle = await adapter(r.providerId).signIn(contextFor(id), (page, open) => {
        entry.page = page;
        if (open && pending.get(id) === entry) void ctx.platform.openExternal(page).catch(() => undefined);
        if (pending.get(id) === entry) announce({ accountId: id, phase: 'waiting', message: null, canReopenPage: true });
      });
    } catch (error) {
      pending.delete(id);
      announce({ accountId: id, phase: 'failed', message: (error as Error).message, canReopenPage: false });
      throw error;
    }
    if (entry.cancelled) entry.handle.cancel();
    void entry.handle.finished.then((result) => finishSignIn(id, entry, result));
  }

  /** The same sign-in in a visible window. Its end can't be observed, so the account's status is checked until it changes. */
  async function signInWithTerminal(id: string): Promise<void> {
    cancelSignIn(id);
    const r = row(id);
    const entry: PendingSignIn = { handle: null, page: null, cancelled: false };
    pending.set(id, entry);
    try {
      await adapter(r.providerId).signInWithTerminal(contextFor(id));
    } catch (error) {
      pending.delete(id);
      throw error;
    }
    announce({ accountId: id, phase: 'waiting', message: 'Finish signing in in the terminal window.', canReopenPage: false });
    void (async () => {
      const until = Date.now() + TERMINAL_WAIT_MS;
      while (!entry.cancelled && Date.now() < until) {
        await new Promise((done) => setTimeout(done, TERMINAL_POLL_MS));
        if (entry.cancelled) break;
        const result = await adapter(r.providerId).checkAccount(contextFor(id)).catch(() => null);
        if (result?.status === 'connected') break;
      }
      await finishSignIn(id, entry, { ok: false, message: null });
    })().catch(() => undefined);
  }

  async function reopenSignInPage(id: string): Promise<void> {
    const page = pending.get(id)?.page;
    if (!page) throw new UserError('That sign-in is no longer waiting. Start it again.');
    await ctx.platform.openExternal(page);
  }

  function cancelSignIn(id: string): void {
    const entry = pending.get(id);
    if (!entry) return;
    entry.cancelled = true;
    entry.handle?.cancel();
    pending.delete(id);
    announce({ accountId: id, phase: 'cancelled', message: null, canReopenPage: false });
  }

  async function signOut(id: string): Promise<Account> {
    const r = row(id);
    await adapter(r.providerId).signOut(contextFor(id));
    activity.log('account.signed-out', `Signed out of “${r.label}”`);
    return check(id);
  }

  // ---- Used by runs -----------------------------------------------------------------------------------------

  /** The account a conversation runs on: its own, or the provider's default. */
  function resolveFor(providerId: string, accountId: string | null): Account {
    const own = accountId ? db.select().from(providerAccounts).where(and(eq(providerAccounts.id, accountId), eq(providerAccounts.providerId, providerId))).get() : undefined;
    const chosen =
      own ?? db.select().from(providerAccounts).where(and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.isDefault, true))).get();
    if (!chosen) throw new UserError(`Connect a ${adapter(providerId).name} account first. Open Accounts in the sidebar.`);
    return toAccount(chosen);
  }

  /** The user's choice, or the first provider there is an account for, so a computer with only one of them just works. */
  function defaultProvider(chosen: ProviderId): ProviderId {
    return list(chosen).length > 0 ? chosen : (list()[0]?.providerId ?? chosen);
  }

  function recordUsage(id: string, windows: UsageWindow[], limited: boolean, resetsAt: number | null): void {
    patch(id, {
      ...(windows.length > 0 ? { usage: JSON.stringify(windows), usageAt: Date.now() } : {}),
      limitedUntil: limited ? resetsAt : null,
    });
    changed();
  }

  function markUsed(id: string): void {
    patch(id, { lastUsedAt: Date.now() });
  }

  function markSignedOut(id: string, detail: string): void {
    patch(id, { status: 'signed-out', statusDetail: detail });
    changed();
  }

  function stopAll(): void {
    for (const id of [...pending.keys()]) cancelSignIn(id);
  }

  return {
    list,
    get,
    contextFor,
    adapter,
    providers,
    refresh,
    check,
    add,
    rename,
    setDefault,
    setAutoSwitch,
    remove,
    signIn,
    signInWithTerminal,
    reopenSignInPage,
    cancelSignIn,
    signOut,
    resolveFor,
    defaultProvider,
    recordUsage,
    markUsed,
    markSignedOut,
    stopAll,
  };
}
export type AccountService = ReturnType<typeof createAccountService>;

export function accountsFolder(dataFolder: string): string {
  return join(dataFolder, 'accounts');
}

function toAccount(r: Row): Account {
  let usage: UsageWindow[] = [];
  try {
    usage = JSON.parse(r.usage) as UsageWindow[];
  } catch {
    usage = [];
  }
  const now = Date.now();
  return {
    id: r.id,
    providerId: r.providerId as ProviderId,
    label: r.label,
    kind: r.kind,
    isDefault: r.isDefault,
    autoSwitch: r.autoSwitch,
    status: r.status,
    statusDetail: r.statusDetail,
    identity: r.identity,
    plan: r.plan,
    signInEndsAt: r.signInEndsAt,
    limitedUntil: r.limitedUntil && r.limitedUntil > now ? r.limitedUntil : null,
    // A window that has reset says nothing about now.
    usage: usage.filter((w) => w.resetsAt === null || w.resetsAt > now),
    usageAt: r.usageAt,
    lastCheckedAt: r.lastCheckedAt,
    lastUsedAt: r.lastUsedAt,
  };
}
