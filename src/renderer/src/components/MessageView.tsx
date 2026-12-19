// One message in a conversation: what the user wrote, what the agent answered and did, or a note in between.
import { ChevronRight, CircleAlert, Info, Redo2, Undo2 } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { FileChanges, Message, RunErrorKind, ToolUse } from '@shared/types';
import { call } from '@/lib/api';
import { duration, fullTime, futureTime, plural } from '@/lib/format';
import { aiName } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { Attachments } from './Attachments';
import { Button, Lamp } from './ui';

/** Memoized: while a reply streams in, only that message is drawn again. `footer` must be null for all but the last. */
export const MessageView = memo(function MessageView({ m, projectId, asking, footer }: { m: Message; projectId: string | null; asking: boolean; footer: ReactNode }) {
  if (m.role === 'notice') {
    return (
      <div className="max-w-full self-start rounded-[var(--radius-control)] bg-sunken px-3 py-1.5 text-small text-muted">
        <p className="flex items-center gap-2">
          <Info size={13} className="flex-none" />
          {m.content}
        </p>
        {m.meta.brief && (
          <Expandable title="What is handed over">
            <p className="selectable mb-1 max-h-72 overflow-y-auto wrap-anywhere whitespace-pre-wrap">{m.meta.brief}</p>
          </Expandable>
        )}
      </div>
    );
  }
  if (m.role === 'user') {
    return (
      <div className="group flex max-w-[85%] flex-col items-end gap-2 self-end">
        {m.meta.attachments && <Attachments conversationId={m.conversationId} items={m.meta.attachments} />}
        {m.content && <div className="selectable rounded-[var(--radius-panel)] border border-line bg-raised px-3.5 py-2.5 wrap-anywhere whitespace-pre-wrap">{m.content}</div>}
        <div className="-mt-1 flex justify-end gap-3 text-caption text-faint">
          <span className="opacity-0 transition-opacity group-hover:opacity-100">{fullTime(m.createdAt)}</span>
          {m.meta.auto && <span>Sent by Smurfy</span>}
        </div>
      </div>
    );
  }
  const tools = m.meta.tools ?? [];
  return (
    <div className="group" data-status={m.status}>
      {tools.length > 0 && <Steps tools={tools} />}
      {m.content && (
        <div className="selectable prose-msg">
          <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: ExternalAnchor }}>
            {m.content}
          </Markdown>
        </div>
      )}
      {m.meta.changes && <Changes m={m} changes={m.meta.changes} projectId={projectId} />}
      {m.status === 'streaming' ? (
        <p className="mt-3 flex items-center gap-2.5 text-small text-muted" role="status">
          <Lamp state={asking ? 'needs-you' : 'working'} />
          {asking ? 'Waiting for your answer' : null}
          {!asking && (currentStep(tools) ?? (m.content ? 'Writing' : 'Thinking'))}
        </p>
      ) : (
        <div className="mt-1.5 flex flex-wrap gap-x-3 text-caption text-faint">
          {m.status === 'stopped' && !m.meta.error && <span className="text-muted">Stopped</span>}
          <span className="flex gap-3 opacity-0 transition-opacity group-hover:opacity-100">
            <span>{fullTime(m.createdAt)}</span>
            {m.model && <span>{m.model}</span>}
            {m.meta.durationMs !== undefined && <span>{duration(m.meta.durationMs)}</span>}
          </span>
        </div>
      )}
      {footer}
    </div>
  );
});

function ExternalAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

const verbs: Record<string, [doing: string, did: string]> = {
  Read: ['Reading', 'Read'],
  Edit: ['Editing', 'Edited'],
  MultiEdit: ['Editing', 'Edited'],
  Write: ['Writing', 'Wrote'],
  NotebookEdit: ['Editing', 'Edited'],
  Grep: ['Searching for', 'Searched for'],
  Glob: ['Looking for', 'Looked for'],
  Bash: ['Running', 'Ran'],
  WebFetch: ['Opening', 'Opened'],
  Run: ['Running', 'Ran'],
  Search: ['Searching for', 'Searched for'],
  'Open page': ['Opening', 'Opened'],
  Delete: ['Deleting', 'Deleted'],
  Move: ['Moving', 'Moved'],
  WebSearch: ['Searching the web for', 'Searched the web for'],
  Task: ['Handing off', 'Handed off'],
};

function stepText(t: ToolUse): string {
  const [doing, did] = verbs[t.name] ?? [`Using ${t.name}:`, `Used ${t.name}:`];
  return `${t.state === 'running' ? doing : did} ${t.summary}`.trim();
}

function currentStep(tools: ToolUse[]): string | null {
  const running = tools.filter((t) => t.state === 'running').at(-1);
  return running ? stepText(running) : null;
}

function Expandable({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="group/more text-small text-muted">
      <summary className="inline-flex cursor-default list-none items-center gap-1 rounded-[var(--radius-tag)] py-0.5 pr-1.5 hover:text-text">
        <ChevronRight size={13} className="transition-transform group-open/more:rotate-90" />
        {title}
      </summary>
      <div className="mt-1 ml-1.5 border-l border-line pl-3">{children}</div>
    </details>
  );
}

/** The files a reply changed. Files of a project open in the user's editor. */
function Changes({ m, changes, projectId }: { m: Message; changes: FileChanges; projectId: string | null }) {
  const undo = m.meta.undo && m.meta.undo.until > Date.now() ? m.meta.undo : null;

  async function toggle() {
    const { confirm, refresh } = useApp.getState();
    const ok = await confirm({
      title: undo!.undone ? 'Put these changes back?' : `Undo the changes to ${plural(changes.total, 'file')}?`,
      body: 'Every file goes back to how it was before this reply, including changes you made yourself while it was working. If a file was changed again since, nothing happens.',
      confirmLabel: undo!.undone ? 'Put back' : 'Undo',
    });
    if (ok && (await attempt(() => call('conversations.toggleUndo', { messageId: m.id })))) await refresh();
  }

  const rows = [
    ...changes.added.map((file) => ({ file, note: 'new' })),
    ...changes.modified.map((file) => ({ file, note: '' })),
    ...changes.deleted.map((file) => ({ file, note: 'deleted' })),
  ];
  return (
    <div className="mt-2.5 flex items-start gap-2">
      <Expandable title={<span className={undo?.undone ? 'line-through' : ''}>{`Changed ${plural(changes.total, 'file')}`}</span>}>
        <ul className="flex max-h-72 flex-col overflow-y-auto">
          {rows.map(({ file, note }) => (
            <li key={file} className="flex gap-2 truncate font-mono text-caption leading-5">
              {projectId && note !== 'deleted' ? (
                <button type="button" className="truncate hover:text-text hover:underline" onClick={() => void attempt(() => call('projects.openInEditor', { id: projectId, relPath: file }))}>
                  {file}
                </button>
              ) : (
                <span className={`truncate ${note === 'deleted' ? 'line-through' : ''}`}>{file}</span>
              )}
              {note && <span className="text-faint">{note}</span>}
            </li>
          ))}
        </ul>
        {changes.total > rows.length && <p>and {changes.total - rows.length} more</p>}
        {changes.incomplete && <p>This folder is too large to compare fully, so some changes may be missing here.</p>}
      </Expandable>
      {undo && m.status !== 'streaming' && (
        <button type="button" onClick={() => void toggle()} className="flex items-center gap-1 rounded-[var(--radius-tag)] py-0.5 text-small text-muted hover:text-text">
          {undo.undone ? <Redo2 size={13} /> : <Undo2 size={13} />}
          {undo.undone ? 'Put back' : 'Undo'}
        </button>
      )}
    </div>
  );
}

function Steps({ tools }: { tools: ToolUse[] }) {
  const refused = tools.filter((t) => t.state === 'denied').length;
  return (
    <details className="group/steps mb-2.5 text-small text-muted">
      <summary className="inline-flex cursor-default list-none items-center gap-1 rounded-[var(--radius-tag)] py-0.5 pr-1.5 hover:text-text">
        <ChevronRight size={13} className="transition-transform group-open/steps:rotate-90" />
        {plural(tools.length, 'step')}
        {refused > 0 && <span className="ml-1.5 text-attention">{refused} refused</span>}
      </summary>
      <ul className="mt-1 ml-1.5 flex flex-col gap-0.5 border-l border-line pl-3">
        {tools.map((t) => (
          <li key={t.id} className="truncate">
            {t.state === 'denied' ? (
              <span className="text-attention">
                Refused: {t.name} {t.summary}
              </span>
            ) : (
              stepText(t)
            )}
            {t.state === 'failed' && <span className="ml-2 text-danger">failed</span>}
            {t.state === 'interrupted' && <span className="ml-2 text-attention">cut off</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

const errorTitles = (ai: string): Record<RunErrorKind, string> => ({
  usage_limit: 'This account reached its plan limit',
  rate_limited: `${ai} is limiting requests for a moment`,
  auth: 'This account is signed out',
  billing: 'This account is out of credit',
  network: `${ai} couldn't be reached`,
  server: `${ai}'s servers have a problem`,
  session_missing: `${ai} couldn't find this conversation`,
  not_installed: `${ai} isn't installed`,
  interrupted: 'This reply was interrupted',
  unknown: `${ai} stopped`,
});

/** Why a reply failed, in plain words, with the one or two things that help. */
export function ErrorCard({
  m,
  others,
  waiting,
  onPickAccount,
  onWait,
  onContinue,
  onAccounts,
  onRetry,
}: {
  m: Message;
  others: boolean;
  /** Already set to continue when the limit resets. */
  waiting: boolean;
  onPickAccount: () => void;
  onWait: () => void;
  onContinue: () => void;
  onAccounts: () => void;
  onRetry: () => void;
}) {
  const error = m.meta.error!;
  const accountProblem = error.kind === 'usage_limit' || error.kind === 'billing';
  const needsYou = accountProblem || error.kind === 'auth';
  return (
    <div role="alert" className={`mt-3 rounded-[var(--radius-panel)] px-4 py-3 ${needsYou ? 'bg-attention-soft' : 'bg-danger-soft'}`}>
      <p className="flex items-center gap-2 font-semibold">
        <CircleAlert size={15} className="flex-none" />
        {errorTitles(aiName(m.providerId))[error.kind]}
      </p>
      <p className="selectable mt-1 text-small wrap-anywhere whitespace-pre-wrap text-muted">{error.message}</p>
      {error.resetsAt && !/resets/i.test(error.message) && <p className="mt-1 text-small">Resets {futureTime(error.resetsAt)}.</p>}
      <div className="mt-2.5 flex gap-2">
        {accountProblem && (
          <Button size="sm" onClick={onPickAccount}>
            {others ? 'Continue with another account' : 'Add another account'}
          </Button>
        )}
        {error.kind === 'usage_limit' && error.resetsAt && error.resetsAt > Date.now() && !waiting && (
          <Button size="sm" onClick={onWait} title="Smurfy has to be open at that time. If it isn't, it continues when you open it.">
            Continue when it resets
          </Button>
        )}
        {error.kind === 'interrupted' && (
          <Button size="sm" onClick={onContinue}>
            Continue where it stopped
          </Button>
        )}
        {error.kind === 'auth' || error.kind === 'not_installed' ? (
          <Button size="sm" onClick={onAccounts}>
            Open Accounts
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={onRetry} title="Puts your last message back in the box, so you can send it again">
            Edit and send again
          </Button>
        )}
      </div>
    </div>
  );
}
