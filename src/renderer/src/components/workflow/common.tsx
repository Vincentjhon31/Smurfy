// Words, marks and questions shared by everything that shows workflows.
import { Bot, Hand, SquareTerminal, UserCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { StepAnswer, WorkflowQuestion, WorkflowRunState, WorkflowRunStep, WorkflowStepKind, WorkflowStepState } from '@shared/types';
import { call } from '@/lib/api';
import { attempt } from '@/stores/app';
import { Button, type LampState } from '@/components/ui';

export const kindIcons: Record<WorkflowStepKind, ReactNode> = { agent: <Bot size={15} />, command: <SquareTerminal size={15} />, approval: <UserCheck size={15} /> };

export const stepStates: Record<WorkflowStepState, { label: string; lamp: LampState }> = {
  pending: { label: 'Not started', lamp: 'off' },
  asking: { label: 'May it start?', lamp: 'needs-you' },
  running: { label: 'Working', lamp: 'working' },
  limit: { label: 'Plan limit reached', lamp: 'needs-you' },
  review: { label: 'Needs your approval', lamp: 'needs-you' },
  done: { label: 'Done', lamp: 'done' },
  ignored: { label: 'Not passed, went on', lamp: 'failed' },
  failed: { label: 'Failed', lamp: 'failed' },
  returning: { label: 'Sending it back', lamp: 'working' },
  stopped: { label: 'Stopped', lamp: 'off' },
};

export const runStates: Record<WorkflowRunState, { label: string; lamp: LampState }> = {
  running: { label: 'Running', lamp: 'working' },
  done: { label: 'Finished', lamp: 'done' },
  failed: { label: 'Failed', lamp: 'failed' },
  stopped: { label: 'Stopped', lamp: 'off' },
};

/** "Working, attempt 2", "Waiting for the folder". */
export function describeState(s: WorkflowRunStep): string {
  if (s.state === 'pending' && s.note) return 'Waiting for the folder';
  const { label } = stepStates[s.state];
  return s.attempts > 0 && s.state !== 'pending' ? `${label}, attempt ${s.attempts + 1}` : label;
}

/** A step that can't go on without the user. */
export function QuestionCard({ question: q, onOpen }: { question: WorkflowQuestion; onOpen?: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function answer(decision: StepAnswer) {
    setBusy(true);
    await attempt(() => call('workflows.answer', { runId: q.runId, stepId: q.stepId, decision, note }));
    setBusy(false);
  }
  return (
    <section aria-label={q.question} className="rounded-[var(--radius-panel)] border border-attention/50 bg-raised px-4 py-3.5">
      <h3 className="flex items-start gap-2 font-semibold wrap-anywhere">
        <Hand size={15} className="mt-0.5 flex-none text-attention" />
        {q.question}
      </h3>
      {onOpen && (
        <button type="button" onClick={onOpen} className="mt-0.5 text-small text-muted hover:text-text hover:underline">
          {q.workflowName}, {q.stepTitle}
        </button>
      )}
      {q.kind === 'start' && q.detail && (
        <pre className="selectable mt-2.5 max-h-60 overflow-y-auto rounded-[var(--radius-control)] bg-sunken px-3 py-2 font-mono text-small leading-5 wrap-anywhere whitespace-pre-wrap">{q.detail}</pre>
      )}
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        maxLength={4000}
        aria-label="Your comment"
        placeholder={q.canSendBack ? 'A comment for the next step, or what should be different' : 'A comment, if you like'}
        className="mt-3 w-full resize-none rounded-[var(--radius-control)] border border-line bg-surface px-2 py-1.5 text-small outline-none placeholder:text-faint focus:border-accent"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer('approve')}>
          {q.kind === 'start' ? 'Start it' : 'Approve'}
        </Button>
        {q.canSendBack && (
          <Button size="sm" disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write what should be different first'} onClick={() => void answer('rework')}>
            Ask for changes
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer('stop')}>
          Stop here
        </Button>
      </div>
    </section>
  );
}
