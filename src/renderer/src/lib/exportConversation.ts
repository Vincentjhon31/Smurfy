// Saves a conversation as Markdown or PDF, for a report or to keep. What the agent did is listed in short; its words in full.
import { createElement } from 'react';
import type { Conversation, Message } from '@shared/types';
import { aiName } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { call } from './api';
import { fullTime } from './format';

export async function exportConversation(id: string, format: 'markdown' | 'pdf'): Promise<void> {
  const loaded = await attempt(() => Promise.all([call('conversations.get', { id }), call('conversations.messages', { id })]));
  if (!loaded) return;
  const markdown = toMarkdown(...loaded);
  const content = format === 'pdf' ? await toPage(loaded[0].title, markdown) : markdown;
  const file = await attempt(() => call('conversations.export', { id, format, content }));
  if (file) useApp.getState().toast(`Saved ${file.split(/[\\/]/).at(-1)}`, { action: { label: 'Show in folder', run: () => void attempt(() => call('conversations.showExport')) } });
}

export function toMarkdown(c: Conversation, messages: Message[]): string {
  const lines = [`# ${c.title}`, '', `${c.projectName ? `Project: ${c.projectName} · ` : ''}Saved ${fullTime(Date.now())} from Smurfy`, ''];
  for (const m of messages) {
    lines.push('---', '');
    if (m.role === 'notice') {
      lines.push(`> ${m.content.replaceAll('\n', '\n> ')}`, '');
      continue;
    }
    const who = m.role === 'user' ? (m.meta.auto ? 'Smurfy' : 'You') : aiName(m.providerId);
    lines.push(`**${who}** · ${fullTime(m.createdAt)}${m.role === 'assistant' && m.model ? ` · ${m.model}` : ''}`, '');
    if (m.meta.attachments?.length) lines.push(`Attached: ${m.meta.attachments.map((a) => a.name).join(', ')}`, '');
    const tools = m.meta.tools ?? [];
    if (tools.length > 0) lines.push(`*${tools.length === 1 ? '1 step' : `${tools.length} steps`}: ${tools.map((t) => `${t.state === 'denied' ? 'refused ' : ''}${t.name} ${t.summary}`.trim()).join('; ')}*`, '');
    if (m.content.trim()) lines.push(m.content.trim(), '');
    const changes = m.meta.changes;
    if (changes) lines.push(`*Changed ${changes.total === 1 ? '1 file' : `${changes.total} files`}: ${[...changes.added, ...changes.modified, ...changes.deleted].join(', ')}*`, '');
    if (m.meta.error) lines.push(`> Stopped: ${m.meta.error.message.split('\n')[0]}`, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** A plain page to print: the Markdown drawn as HTML, without any HTML of its own. */
async function toPage(title: string, markdown: string): Promise<string> {
  const [{ renderToStaticMarkup }, { default: Markdown }, { default: remarkGfm }] = await Promise.all([import('react-dom/server'), import('react-markdown'), import('remark-gfm')]);
  const body = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], skipHtml: true }, markdown));
  const safeTitle = title.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`;
}

const PAGE_STYLE = `
  body { font: 11pt/1.55 "Segoe UI", system-ui, sans-serif; color: #1d1d22; margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 4pt; }
  h2, h3 { font-size: 13pt; margin: 14pt 0 4pt; }
  hr { border: 0; border-top: 1px solid #d9d9e0; margin: 14pt 0; }
  p { margin: 0 0 8pt; }
  em { color: #5a5a66; }
  blockquote { margin: 0 0 8pt; padding: 4pt 10pt; border-left: 3px solid #c9c2ee; background: #f6f4fd; color: #4a4a55; }
  code { font: 9.5pt Consolas, "Cascadia Mono", monospace; background: #f1f1f4; padding: 0 3px; border-radius: 3px; }
  pre { background: #f1f1f4; padding: 8pt; border-radius: 4px; white-space: pre-wrap; word-break: break-word; }
  pre code { background: none; padding: 0; }
  table { border-collapse: collapse; margin: 0 0 8pt; }
  th, td { border: 1px solid #d9d9e0; padding: 3pt 6pt; text-align: left; vertical-align: top; }
  img { max-width: 100%; }
  a { color: #5b2bd1; }
`;
