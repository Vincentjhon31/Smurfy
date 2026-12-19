// A run, live: how far it is, what each step reported, and what waits for you.
import { ArrowLeft, MessageSquare, RotateCcw, Square } from 'lucide-react';
import type { WorkflowRunDoc, WorkflowRunStep, WorkflowStep } from '@shared/types';
import { inOrder } from '@shared/workflow';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { call } from '@/lib/api';
import { duration, fullTime, relativeTime } from '@/lib/format';
import { useAi } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { useWorkflows } from '@/stores/workflows';
import { ApprovalCard } from '@/components/Approvals';
import { Button, IconButton, Lamp } from '@/components/ui';
import { describeState, kindIcons, QuestionCard, runStates, stepStates } from './common';

export function RunPanel({ doc, stepId, onStep }: { doc: WorkflowRunDoc; stepId: string | null; onStep: (id: string | null) => void }) {
  const step = doc.steps.find((s) => s.id === stepId);
  const state = doc.states.find((s) => s.stepId === stepId);
  return step && state ? <StepResult doc={doc} step={step} state={state} onBack={() => onStep(null)} /> : <RunOverview doc={doc} onStep={onStep} />;
}

function RunOverview({ doc: { run, steps, links, states }, onStep }: { doc: WorkflowRunDoc; onStep: (id: string) => void }) {
  const questions = useWorkflows((s) => s.questions).filter((q) => q.runId === run.id);
  const approvals = useAi((s) => s.approvals).filter((a) => states.some((s) => s.conversationId === a.conversationId));
  const ended = run.state === 'failed' || run.state === 'stopped';
  return (
    <div className="flex flex-col gap-5 p-4">
      <div>
        <h2 className="flex items-center gap-2 text-lead font-semibold">
          <Lamp state={questions.length + approvals.length > 0 ? 'needs-you' : runStates[run.state].lamp} />
          {questions.length + approvals.length > 0 ? 'Waiting for you' : runStates[run.state].label}
        </h2>
        <p className="mt-1 text-small text-muted" title={fullTime(run.createdAt)}>
          Started {relativeTime(run.createdAt)}
          {run.finishedAt !== null && `, took ${duration(run.finishedAt - run.createdAt)}`}
        </p>
        {run.error && <p className={`selectable mt-2 wrap-anywhere ${run.state === 'failed' ? 'text-danger' : 'text-muted'}`}>{run.error}</p>}
        {run.state === 'running' && (
          <Button size="sm" className="mt-3" icon={<Square size={10} fill="currentColor" />} onClick={() => void attempt(() => call('workflows.stop', { runId: run.id }))}>
            Stop the workflow
          </Button>
        )}
        {ended && (
          <Button size="sm" variant="primary" className="mt-3" icon={<RotateCcw size={13} />} title="Steps that are done stay done" onClick={() => void attempt(() => call('workflows.resume', { runId: run.id }))}>
            Resume from there
          </Button>
        )}
      </div>
      {questions.map((q) => (
        <QuestionCard key={`${q.stepId}-${q.kind}`} question={q} onOpen={() => onStep(q.stepId)} />
      ))}
      {approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} onOpen={() => useApp.getState().openSide({ name: 'conversation', id: a.conversationId })} />
      ))}
      <section>
        <h3 className="mb-1 text-small font-semibold text-muted">Steps</h3>
        <ol className="-mx-2">
          {inOrder(steps, links).map((s) => {
            const state = states.find((x) => x.stepId === s.id)!;
            return (
              <li key={s.id}>
                <button type="button" onClick={() => onStep(s.id)} className="flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-hover">
                  <Lamp state={stepStates[state.state].lamp} />
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <span className="flex-none text-caption text-faint">{describeState(state)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </section>
      {run.input && (
        <section>
          <h3 className="mb-1 text-small font-semibold text-muted">What you asked for</h3>
          <p className="selectable wrap-anywhere whitespace-pre-wrap">{run.input}</p>
        </section>
      )}
    </div>
  );
}

function StepResult({ doc, step: s, state, onBack }: { doc: WorkflowRunDoc; step: WorkflowStep; state: WorkflowRunStep; onBack: () => void }) {
  const question = useWorkflows((w) => w.questions).find((q) => q.runId === doc.run.id && q.stepId === s.id);
  const approvals = useAi((a) => a.approvals).filter((a) => a.conversationId === state.conversationId);
  const exists = useApp((a) => a.recent.some((c) => c.id === state.conversationId));
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-start gap-1.5">
        <IconButton label="All steps" size="sm" onClick={onBack} className="-ml-1">
          <ArrowLeft size={14} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-lead font-semibold">
            <span className="flex-none text-muted">{kindIcons[s.kind]}</span>
            <span className="min-w-0 truncate">{s.title}</span>
          </h2>
          <p className="mt-0.5 flex items-center gap-2 text-small text-muted">
            <Lamp state={approvals.length > 0 ? 'needs-you' : stepStates[state.state].lamp} />
            {describeState(state)}
            {state.startedAt !== null && state.finishedAt !== null && `, ${duration(state.finishedAt - state.startedAt)}`}
            {state.sentBack > 0 && `, sent back ${state.sentBack === 1 ? 'once' : `${state.sentBack} times`}`}
          </p>
        </div>
      </div>
      {state.note && <p className={`selectable wrap-anywhere ${state.state === 'failed' || state.state === 'ignored' ? 'text-danger' : 'text-muted'}`}>{state.note}</p>}
      {state.conversationId && exists && (
        <Button size="sm" className="self-start" icon={<MessageSquare size={13} />} onClick={() => useApp.getState().openSide({ name: 'conversation', id: state.conversationId! })}>
          Open its conversation
        </Button>
      )}
      {question && <QuestionCard question={question} />}
      {approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} />
      ))}
      {state.output && (
        <section>
          <h3 className="mb-1.5 text-small font-semibold text-muted">{s.kind === 'command' ? 'Output' : s.kind === 'agent' ? 'Its report' : 'Your answer'}</h3>
          {s.kind === 'command' ? (
            <pre className="selectable max-h-[60vh] overflow-auto rounded-[var(--radius-control)] bg-sunken px-3 py-2 font-mono text-small leading-5 wrap-anywhere whitespace-pre-wrap">{state.output}</pre>
          ) : (
            <div className="prose-msg selectable">
              <Markdown remarkPlugins={[remarkGfm]}>{state.output}</Markdown>
            </div>
          )}
        </section>
      )}
      {s.instructions && !(question?.kind === 'start') && (
        <section>
          <h3 className="mb-1.5 text-small font-semibold text-muted">{s.kind === 'command' ? 'Command' : s.kind === 'agent' ? 'Its task' : 'The question'}</h3>
          <p className={`selectable wrap-anywhere whitespace-pre-wrap text-muted ${s.kind === 'command' ? 'font-mono text-small' : ''}`}>{s.instructions}</p>
        </section>
      )}
    </div>
  );
}
