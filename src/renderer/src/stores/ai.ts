// AI providers, their accounts, and sign-ins in progress.
import { create } from 'zustand';
import { useMemo } from 'react';
import type { Account, Approval, ModelOption, ProviderId, ProviderInfo, SignInUpdate, UsageWindow } from '@shared/types';
import { call } from '@/lib/api';
import { useApp } from './app';

interface AiState {
  /** null until the first answer arrives. */
  providers: ProviderInfo[] | null;
  signIns: Record<string, SignInUpdate>;
  /** Questions agents are waiting on, oldest first. */
  approvals: Approval[];
  setSignIn(update: SignInUpdate): void;
}

export const useAi = create<AiState>((set, get) => ({
  providers: null,
  signIns: {},
  approvals: [],
  setSignIn(update) {
    const signIns = { ...get().signIns };
    if (update.phase === 'starting' || update.phase === 'waiting') signIns[update.accountId] = update;
    else delete signIns[update.accountId];
    set({ signIns });
  },
}));

let request = 0;

/** Only the newest answer counts, so a slow older one can't overwrite it. */
export async function loadProviders(refresh = false): Promise<void> {
  const mine = ++request;
  try {
    const providers = await call(refresh ? 'providers.refresh' : 'providers.list');
    if (mine === request) useAi.setState({ providers });
  } catch (error) {
    useApp.getState().toast((error as Error).message, { tone: 'error' });
  }
}

export async function loadApprovals(): Promise<void> {
  useAi.setState({ approvals: await call('approvals.list').catch(() => []) });
}

/** Every account of every provider. */
export function useAccounts(): Account[] {
  const providers = useAi((s) => s.providers);
  return useMemo(() => providers?.flatMap((p) => p.accounts) ?? [], [providers]);
}
const noModels: ModelOption[] = [];
export const useModels = (providerId: string | undefined): ModelOption[] => useAi((s) => s.providers?.find((p) => p.id === providerId)?.models ?? noModels);

/** How an AI is called in a sentence. */
const names: Record<ProviderId, string> = { 'claude-code': 'Claude', copilot: 'Copilot', codex: 'ChatGPT' };
export const aiName = (providerId: string | null | undefined): string => names[providerId as ProviderId] ?? 'The AI';

/** An account's name, with its provider where there is more than one. */
export const accountName = (a: Account, all: Account[]): string => (all.some((x) => x.providerId !== a.providerId) ? `${aiName(a.providerId)}, ${a.label}` : a.label);

/** The provider new conversations use. */
export function useDefaultProvider(): ProviderId {
  const accounts = useAccounts();
  const chosen = useApp((s) => s.settings?.defaultProvider ?? 'claude-code');
  return accounts.some((a) => a.providerId === chosen) ? chosen : (accounts[0]?.providerId ?? chosen);
}

/** The account the next message will use: the conversation's own, or its provider's default. */
export function accountFor(accounts: Account[], providerId: string, accountId: string | null): Account | undefined {
  const own = accounts.filter((a) => a.providerId === providerId);
  return own.find((a) => a.id === accountId) ?? own.find((a) => a.isDefault);
}

const windowNames: Record<string, string> = { five_hour: '5 hours', seven_day: 'Week', thirty_day: 'Month' };
export const windowName = (w: UsageWindow) => windowNames[w.id] ?? w.id.replace(/^seven_day_/, 'Week, ').replace(/_/g, ' ');

/** The window closest to its limit: the one that will stop work first. */
export function tightest(account: Account): UsageWindow | undefined {
  return [...account.usage].sort((a, b) => b.utilization - a.utilization)[0];
}
