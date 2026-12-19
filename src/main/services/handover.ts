// What a provider session is told when it takes over a conversation. Built from saved records, without asking an AI,
// so it works when the account has nothing left and always says the same thing for the same conversation.
import type { Message, RunErrorKind } from '@shared/types';

/** How much earlier conversation goes along when a provider session can't be resumed. About 10,000 tokens. */
export const CARRY_OVER_CHARS = 40_000;
const MAX_ACTIONS = 60;
const MAX_FILES = 80;

/** What Smurfy sends when it continues by itself. */
export const CONTINUE = 'Continue where you stopped.';

const reasons: Partial<Record<RunErrorKind, string>> = {
  usage_limit: 'the account reached its plan limit',
  interrupted: 'the app closed',
  network: 'the connection failed',
  server: "the provider's servers failed",
  rate_limited: 'the provider limited requests',
  auth: 'the account was signed out',
  billing: 'the account ran out of credit',
};

/**
 * Describes work that was cut off: what was asked, what is already done, and what may be half done.
 * Covers every unfinished reply since the last complete one, so nothing is lost when several accounts stop in a row.
 * Returns null if the last reply finished.
 */
export function buildBrief(history: Message[]): string | null {
  const lastReply = history.filter((m) => m.role === 'assistant').at(-1);
  if (!lastReply || lastReply.status === 'complete') return null;
  const lastDone = history.findLastIndex((m) => m.role === 'assistant' && m.status === 'complete');
  const open = history.slice(lastDone + 1);
  const openReplies = open.filter((m) => m.role === 'assistant');

  const requests = open.filter((m) => m.role === 'user' && !m.meta.auto).map((m) => tail(m.content.trim(), 4000));
  const tools = openReplies.flatMap((m) => m.meta.tools ?? []);
  const inState = (state: string) => [...new Set(tools.filter((t) => t.state === state).map((t) => `${t.name} ${t.summary}`.trim()))];
  const changes = openReplies.map((m) => m.meta.changes).filter((c) => c !== undefined);
  const files = [
    ...new Set([
      ...changes.flatMap((c) => c.added).map((f) => `${f} (new)`),
      ...changes.flatMap((c) => c.modified),
      ...changes.flatMap((c) => c.deleted).map((f) => `${f} (deleted)`),
    ]),
  ];
  const written = openReplies.findLast((m) => m.content.trim())?.content.trim();
  const why = (lastReply.meta.error && reasons[lastReply.meta.error.kind]) ?? (lastReply.status === 'stopped' ? 'the user stopped it' : 'it failed');

  return [
    `The last reply was cut off because ${why}.`,
    section('Unfinished request', requests),
    written ? `The last thing written before it stopped:\n${tail(written, 1500)}` : null,
    section('Already done. Do not repeat these', clip(inState('done'), MAX_ACTIONS)),
    section('Was running when it stopped, so it may be half done. Check before doing it again', inState('interrupted')),
    section('Files changed so far', clip(files, MAX_FILES)),
    changes.some((c) => c.incomplete) ? 'The folder is large, so the list of changed files may be incomplete.' : null,
    'Next step: look at the current state of the files above, work out what the unfinished request still needs, and do only that.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function section(title: string, items: string[]): string | null {
  return items.length > 0 ? `${title}:\n${items.map((i) => `- ${i}`).join('\n')}` : null;
}
const clip = (items: string[], max: number) => (items.length > max ? [`(${items.length - max} earlier ones left out)`, ...items.slice(-max)] : items);
const tail = (text: string, max: number) => (text.length > max ? `…${text.slice(-max)}` : text);

/** The text that goes to the provider: the message, preceded by whatever its session doesn't know. */
export function buildPrompt(input: { content: string; history: Message[]; brief: string | null; changedInstructions: string | null; news: string[] }): string {
  const parts: string[] = [];
  const transcript = carryOver(input.history);
  if (transcript) {
    parts.push(
      'This conversation continues from an earlier session that you cannot see. The transcript below is background, oldest first. ' +
        'Work listed there may already be done, so check the current files before repeating any of it.',
      `<earlier_conversation>\n${transcript}\n</earlier_conversation>`,
    );
  }
  if (input.brief) parts.push(`<handover>\n${input.brief}\n</handover>`);
  if (input.changedInstructions) parts.push(`The instructions for this project have changed. Follow these from now on:\n${input.changedInstructions}`);
  if (input.news.length > 0) parts.push(`Since your last reply:\n${input.news.map((n) => `- ${n}`).join('\n')}`);
  if (parts.length === 0) return input.content;
  return `${parts.join('\n\n')}\n\nMy new message:\n${input.content}`;
}

/** The newest messages that fit the budget, oldest first. */
export function carryOver(history: Message[], budget = CARRY_OVER_CHARS): string {
  const kept: string[] = [];
  let left = budget;
  for (const m of [...history].reverse()) {
    if (m.role === 'notice') continue;
    const done = (m.meta.tools ?? []).filter((t) => t.state === 'done').map((t) => `${t.name} ${t.summary}`.trim());
    const files = m.meta.attachments?.map((a) => a.name) ?? [];
    if (!m.content.trim() && done.length === 0 && files.length === 0) continue;
    const entry = [`${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.trim()}`, ...(files.length > 0 ? [`(attached: ${files.join(', ')})`] : []), ...(done.length > 0 ? [`(completed actions: ${done.join('; ')})`] : [])].join('\n');
    if (entry.length > left) {
      // Always keep the end of the newest message, however long it is.
      if (kept.length === 0) kept.push(`…${entry.slice(-left)}`);
      kept.push('(earlier messages left out)');
      break;
    }
    left -= entry.length;
    kept.push(entry);
  }
  return kept.reverse().join('\n\n');
}
