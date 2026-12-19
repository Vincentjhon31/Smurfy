// The list of providers Smurfy can use. Add a new adapter here.
import type { ProviderId } from '@shared/types';
import { createClaudeCodeAdapter } from './claude-code';
import { createCodexAdapter } from './codex';
import type { Command } from './claude-code/command';
import { createCopilotAdapter } from './copilot';
import type { ProviderAdapter } from './types';

export type ProviderRegistry = Map<ProviderId, ProviderAdapter>;

export function createProviderRegistry(
  options: { claudeCommand?: Command; /** null: as if it were not installed. */ copilotCommand?: Command | null; /** null: as if it were not installed. */ codexCommand?: Command | null } = {},
): ProviderRegistry {
  const adapters = [
    createClaudeCodeAdapter({ command: options.claudeCommand }),
    createCopilotAdapter({ command: options.copilotCommand ?? undefined, missing: options.copilotCommand === null }),
    createCodexAdapter({ command: options.codexCommand ?? undefined, missing: options.codexCommand === null }),
  ];
  return new Map(adapters.map((a) => [a.id, a]));
}
