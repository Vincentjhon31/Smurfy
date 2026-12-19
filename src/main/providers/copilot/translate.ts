// Turns what Copilot reports over the Agent Client Protocol into Smurfy's run events.
// No process here, so it can be tested with recorded messages.
import { basename } from 'node:path';
import type { ToolUse } from '@shared/types';
import type { RunEvent, RunOutcome } from '../types';

export type Json = Record<string, unknown>;
export const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
export const asObjects = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asObject) : []);
const asString = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export class CopilotTranslator {
  private wroteText = false;
  private afterTool = false;
  private tools = new Set<string>();
  /** Copilot reports a failure as the last piece of its reply. If more text follows, it was just text. */
  private problem: string | null = null;
  /** How full the model's memory is. */
  context: RunOutcome['context'] = null;
  said = '';

  push(update: Json): RunEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.onText(asString(asObject(update.content).text) ?? '');
      case 'tool_call':
        return this.onTool(update);
      case 'tool_call_update':
        return this.onToolUpdate(update);
      case 'usage_update':
        if (typeof update.used === 'number' && typeof update.size === 'number' && update.size > 0) this.context = { used: update.used, size: update.size };
        return [];
      default:
        return []; // thoughts, plans and commands
    }
  }

  /** The error the reply ended with, if any. */
  failure(): string | null {
    return this.problem;
  }

  private onText(text: string): RunEvent[] {
    if (!text) return [];
    // Copilot's own remarks come whole, while the model's words arrive in small pieces.
    if (/^Info: \S/.test(text)) return [];
    const held = this.problem;
    this.problem = null;
    const out = held ? this.write(held) : [];
    if (/^Error: \S/.test(text)) {
      this.problem = text;
      return out;
    }
    return [...out, ...this.write(text)];
  }

  private write(text: string): RunEvent[] {
    const gap = this.wroteText && this.afterTool ? '\n\n' : '';
    this.afterTool = false;
    this.wroteText = true;
    this.said += gap + text;
    return [{ type: 'text', delta: gap + text }];
  }

  private onTool(update: Json): RunEvent[] {
    const id = asString(update.toolCallId);
    if (!id || this.tools.has(id)) return [];
    this.tools.add(id);
    this.afterTool = true;
    return [{ type: 'tool-start', tool: describeTool(id, update) }];
  }

  private onToolUpdate(update: Json): RunEvent[] {
    const id = asString(update.toolCallId);
    if (!id || (update.status !== 'completed' && update.status !== 'failed')) return [];
    const refused = asObject(update.rawOutput).code === 'rejected';
    return [{ type: 'tool-end', id, state: refused ? 'denied' : update.status === 'completed' ? 'done' : 'failed' }];
  }
}

const names: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Run', fetch: 'Open page' };

function describeTool(id: string, update: Json): ToolUse {
  const input = asObject(update.rawInput);
  const kind = asString(update.kind) ?? 'other';
  const title = asString(update.title);
  // GPT models change files with a patch, which comes as plain text.
  const patched = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/m.exec(asString(update.rawInput) ?? '')?.[1]?.trim();
  const path = asString(input.path) ?? asString(input.fileName) ?? patched ?? null;
  // What really happens comes first. The title can be the model's own words.
  const summary = asString(input.command) ?? asString(input.pattern) ?? asString(input.url) ?? (path ? basename(path.replace(/\\/g, '/')) : null) ?? title ?? '';
  const line = summary.split(/\r?\n/)[0]!.trim();
  return {
    id,
    name: names[kind] ?? (title?.split(':')[0] || 'Tool'),
    summary: line.length > 120 ? `${line.slice(0, 119)}…` : line,
    ...(kind === 'edit' && path ? { path } : {}),
    state: 'running',
  };
}
