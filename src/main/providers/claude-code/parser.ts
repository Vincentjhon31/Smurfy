// Turns Claude Code's stream-json output, one JSON object per line, into Smurfy's run events.
// No process or file access here, so it can be tested with recorded output.
import { basename } from 'node:path';
import type { UsageWindow } from '@shared/types';
import type { RunEvent, RunOutcome } from '../types';
import { classifyClaudeFailure } from './errors';

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const asNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** The CLI reports reset times in seconds. */
const secondsToMs = (v: unknown): number | null => {
  const n = asNumber(v);
  return n === null ? null : n * 1000;
};

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

export class ClaudeStreamParser {
  private wroteText = false;
  private streamed = new Set<string>();
  private startedTools = new Set<string>();
  private apiError: { code: string | null; text: string } | null = null;
  private limited = false;
  private resetsAt: number | null = null;
  private result: Json | null = null;
  /** Commands it started in the background that are still running. */
  private background: { taskId: string; description: string | null }[] = [];
  /** The command of each tool call, and the tool call of each background task. */
  private commands = new Map<string, string>();
  private taskTools = new Map<string, string>();
  private again = false;
  private lastModel: string | null = null;
  /** What the model read and wrote in its last step. That is what its memory holds now. */
  private held: number | null = null;
  private compacted = false;

  /** Feeds one line. Lines that aren't JSON, and event types we don't know, are ignored. */
  push(line: string): RunEvent[] {
    let event: Json | null;
    try {
      event = asObject(JSON.parse(line));
    } catch {
      return [];
    }
    if (!event) return [];
    // Events from subagents carry the id of the tool call that started them. Only the main conversation is shown.
    const main = event.parent_tool_use_id === null || event.parent_tool_use_id === undefined;
    switch (event.type) {
      case 'system':
        if (event.subtype === 'background_tasks_changed') {
          this.background = asArray(event.tasks).flatMap((t) => {
            const task = asObject(t);
            const taskId = asString(task?.task_id);
            return taskId ? [{ taskId, description: asString(task?.description) }] : [];
          });
        }
        if (event.subtype === 'task_started' && typeof event.task_id === 'string' && typeof event.tool_use_id === 'string') this.taskTools.set(event.task_id, event.tool_use_id);
        // A background command that ended after the answer: it tells the model, which then answers again.
        if (this.result && (event.subtype === 'task_notification' || event.subtype === 'init')) this.again = true;
        return event.subtype === 'init' ? this.onInit(event) : event.subtype === 'compact_boundary' && main ? this.onCompact(event) : [];
      case 'stream_event':
        return main ? this.onStream(asObject(event.event)) : [];
      case 'assistant':
        return main ? this.onAssistant(event) : [];
      case 'user':
        return main ? this.onUser(asObject(event.message)) : [];
      case 'rate_limit_event':
        return this.onRateLimit(asObject(event.rate_limit_info));
      case 'result':
        if (main) this.result = event;
        return [];
      default:
        return [];
    }
  }

  /** The answer is complete. Claude Code can stay open after it: see `waiting`. */
  get answered(): boolean {
    return this.result !== null;
  }

  /** Commands it started in the background are still running. Claude Code waits for them, and answers again by itself when they end. */
  get waiting(): boolean {
    return this.background.length > 0;
  }

  /** The commands it started in the background that are still running, and what it said each is for. */
  get backgroundTasks(): { description: string | null; command: string | null }[] {
    return this.background.map((t) => ({ description: t.description, command: this.commands.get(this.taskTools.get(t.taskId) ?? '') ?? null }));
  }

  /** It began to answer again by itself, after its answer. */
  get continuing(): boolean {
    return this.again;
  }

  /** Call once the process has ended, or the answer is complete and it has been let go. */
  finish(exit: { code: number | null; stderr: string; cancelled: boolean }): RunOutcome {
    const r = this.result;
    const usage = asObject(r?.usage);
    const base = {
      finalText: r && r.is_error !== true ? asString(r.result) : null,
      // Cached input still counts as input the model read.
      inputTokens: usage
        ? (asNumber(usage.input_tokens) ?? 0) + (asNumber(usage.cache_read_input_tokens) ?? 0) + (asNumber(usage.cache_creation_input_tokens) ?? 0)
        : null,
      outputTokens: asNumber(usage?.output_tokens),
      deniedToolIds: asArray(r?.permission_denials)
        .map((d) => asString(asObject(d)?.tool_use_id))
        .filter((id): id is string => id !== null),
      context: this.context(),
      compacted: this.compacted,
    };
    if (exit.cancelled) return { ...base, status: 'stopped', error: null };

    // A failed run can still say subtype "success", so is_error decides.
    if (r && r.is_error !== true) return { ...base, status: 'complete', error: null };

    const text =
      this.apiError?.text ||
      asArray(r?.errors).map(String).join('\n') ||
      asString(r?.result) ||
      exit.stderr.trim() ||
      (exit.code === 0 ? '' : `Claude Code ended with code ${exit.code ?? 'unknown'}.`);
    const error = classifyClaudeFailure({
      text,
      code: this.apiError?.code ?? null,
      startupFailure: asString(r?.startup_failure_reason),
      limited: this.limited,
      resetsAt: this.resetsAt,
    });
    return { ...base, status: 'failed', error };
  }

  private context(): RunOutcome['context'] {
    const perModel = asObject(this.result?.modelUsage) ?? {};
    const size = asNumber(asObject(perModel[this.lastModel ?? ''])?.contextWindow);
    return this.held !== null && size ? { used: this.held, size } : null;
  }

  /** The earlier conversation was replaced with a summary. How much is left is known after the next step. */
  private onCompact(event: Json): RunEvent[] {
    this.compacted = true;
    this.held = null;
    if (asObject(event.compact_metadata)?.trigger !== 'auto') return [];
    const id = `compact-${asString(event.uuid) ?? this.startedTools.size}`;
    return [{ type: 'tool-start', tool: { id, name: 'Compact', summary: 'Memory was full: summarized the earlier conversation', state: 'done' } }];
  }

  private onInit(event: Json): RunEvent[] {
    const sessionId = asString(event.session_id);
    return sessionId ? [{ type: 'session', sessionId, model: asString(event.model) }] : [];
  }

  private onStream(event: Json | null): RunEvent[] {
    if (!event) return [];
    if (event.type === 'message_start') {
      const id = asString(asObject(event.message)?.id);
      if (id) this.streamed.add(id);
    } else if (event.type === 'content_block_start' && asObject(event.content_block)?.type === 'text') {
      return this.paragraph();
    } else if (event.type === 'content_block_delta') {
      const delta = asObject(event.delta);
      const text = delta?.type === 'text_delta' ? asString(delta.text) : null;
      if (text) {
        this.wroteText = true;
        return [{ type: 'text', delta: text }];
      }
    }
    return [];
  }

  /** Separates text written before and after a tool call. */
  private paragraph(): RunEvent[] {
    return this.wroteText ? [{ type: 'text', delta: '\n\n' }] : [];
  }

  private onAssistant(event: Json): RunEvent[] {
    const message = asObject(event.message);
    if (!message) return [];
    const blocks = asArray(message.content).map(asObject).filter((b): b is Json => b !== null);
    if (event.error || event.is_api_error_message === true) {
      this.apiError = {
        code: asString(event.error),
        text: blocks.map((b) => asString(b.text) ?? '').join('\n'),
      };
      return [];
    }
    const usage = asObject(message.usage);
    const model = asString(message.model);
    if (usage && model && model !== '<synthetic>') {
      this.lastModel = model;
      this.held = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'].reduce((sum, key) => sum + (asNumber(usage[key]) ?? 0), 0);
    }
    const out: RunEvent[] = [];
    const alreadyStreamed = this.streamed.has(asString(message.id) ?? '');
    for (const block of blocks) {
      if (block.type === 'text' && !alreadyStreamed) {
        const text = asString(block.text);
        if (text) {
          out.push(...this.paragraph(), { type: 'text', delta: text });
          this.wroteText = true;
        }
      } else if (block.type === 'tool_use') {
        const id = asString(block.id);
        const name = asString(block.name);
        if (id && name && !this.startedTools.has(id)) {
          this.startedTools.add(id);
          const input = asObject(block.input) ?? {};
          const command = asString(input.command);
          if (command) this.commands.set(id, command);
          const path = EDIT_TOOLS.has(name) ? (asString(input.file_path) ?? asString(input.notebook_path)) : null;
          out.push({ type: 'tool-start', tool: { id, name, summary: summarizeTool(name, input), ...(path ? { path } : {}), state: 'running' } });
        }
      }
    }
    return out;
  }

  private onUser(message: Json | null): RunEvent[] {
    return asArray(message?.content)
      .map(asObject)
      .filter((b): b is Json => b !== null && b.type === 'tool_result' && typeof b.tool_use_id === 'string')
      .map((b) => ({ type: 'tool-end', id: b.tool_use_id as string, state: b.is_error === true ? 'failed' : 'done' }));
  }

  private onRateLimit(info: Json | null): RunEvent[] {
    if (!info) return [];
    const windows: UsageWindow[] = [];
    for (const [id, raw] of Object.entries(asObject(info.unifiedWindows) ?? {})) {
      const w = asObject(raw);
      const utilization = asNumber(w?.utilization);
      if (w && utilization !== null) windows.push({ id, utilization, resetsAt: secondsToMs(w.resetsAt) });
    }
    const type = asString(info.rateLimitType);
    const utilization = asNumber(info.utilization);
    if (windows.length === 0 && type && utilization !== null) {
      windows.push({ id: type, utilization, resetsAt: secondsToMs(info.resetsAt) });
    }
    if (info.status === 'rejected') {
      this.limited = true;
      this.resetsAt = secondsToMs(info.resetsAt);
    }
    return [{ type: 'usage', windows, limited: info.status === 'rejected', resetsAt: secondsToMs(info.resetsAt) }];
  }
}

/** A few words saying what a tool call acts on. */
export function summarizeTool(name: string, input: Json): string {
  const file = asString(input.file_path) ?? asString(input.notebook_path) ?? asString(input.path);
  const text =
    (name === 'Grep' || name === 'Glob' ? asString(input.pattern) : null) ??
    (file ? basename(file.replace(/\\/g, '/')) : null) ??
    asString(input.description) ??
    asString(input.command) ??
    asString(input.url) ??
    asString(input.query) ??
    asString(input.pattern) ??
    '';
  const line = text.split(/\r?\n/)[0]!.trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
