import { eq } from 'drizzle-orm';
import { settingsSchema } from '@shared/ipc';
import type { Settings } from '@shared/types';
import { appSettings } from '../db/schema';
import type { ServiceContext } from './context';

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  editor: 'vscode',
  defaultPermissionMode: 'read-only',
  dockOpen: true,
  sidebarWidth: 264,
  sidebarCollapsed: false,
  savedPrompts: [],
  dockWidth: 340,
  checkUpdates: true,
  defaultProvider: 'claude-code',
};

const KEY = 'settings';

export function createSettingsService(ctx: ServiceContext) {
  function get(): Settings {
    const row = ctx.db.select().from(appSettings).where(eq(appSettings.key, KEY)).get();
    if (!row) return { ...DEFAULT_SETTINGS };
    // Unknown or broken values fall back to defaults one field at a time, so one bad value never resets everything.
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(row.value) as Record<string, unknown>;
    } catch {
      stored = {};
    }
    const merged = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    const shape = settingsSchema.shape as Record<string, { safeParse(v: unknown): { success: boolean } }>;
    for (const [k, v] of Object.entries(stored)) {
      if (shape[k]?.safeParse(v).success) merged[k] = v;
    }
    return merged as unknown as Settings;
  }

  function update(patch: Partial<Settings>): Settings {
    const next = settingsSchema.parse({ ...get(), ...patch });
    ctx.db
      .insert(appSettings)
      .values({ key: KEY, value: JSON.stringify(next), updatedAt: Date.now() })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(next), updatedAt: Date.now() } })
      .run();
    return next;
  }

  return { get, update };
}
export type SettingsService = ReturnType<typeof createSettingsService>;
