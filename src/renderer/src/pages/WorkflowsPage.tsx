// Every workflow, its last run, and what waits for you.
import { MoreHorizontal, Plus } from 'lucide-react';
import type { WorkflowSummary } from '@shared/types';
import { call } from '@/lib/api';
import { plural, relativeTime } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { forgetWorkflow, loadWorkflows, useWorkflows } from '@/stores/workflows';
import { Button, EmptyState, IconButton, Lamp, Menu, Tag } from '@/components/ui';
import { QuestionCard, runStates } from '@/components/workflow/common';

/** Asks for a kind and a name, then opens the new workflow. */
export async function createWorkflow(): Promise<void> {
  const { choose, prompt, navigate, projects, route } = useApp.getState();
  const template = await choose('New workflow', [
    { id: 'feature', label: 'Build a feature', detail: 'Requirements, backend, frontend, testing, and your final review. Change it as you like.' },
    { id: 'empty', label: 'Empty', detail: 'Add your own steps.' },
  ]);
  if (!template) return;
  const name = await prompt({ title: 'New workflow', label: 'Name', initial: template === 'feature' ? 'Build a feature' : 'Workflow', confirmLabel: 'Create' });
  if (!name) return;
  const projectId = route.name === 'project' ? route.id : projects.length === 1 ? projects[0]!.id : null;
  const created = await attempt(() => call('workflows.create', { name, projectId, template: template as 'feature' | 'empty' }));
  if (!created) return;
  await loadWorkflows();
  navigate({ name: 'workflow', id: created.id });
}

export function WorkflowsPage() {
  const workflows = useApp((s) => s.workflows);
  const questions = useWorkflows((s) => s.questions);
  const navigate = useApp((s) => s.navigate);
  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-16">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h1 className="text-display font-semibold tracking-[-0.015em]">Workflows</h1>
          <p className="mt-1.5 max-w-[62ch] text-muted">Steps that run by themselves, in order. The next one starts only when the one before it is really done, and you decide what that means.</p>
        </div>
        <Button variant="primary" icon={<Plus size={15} />} onClick={() => void createWorkflow()}>
          New workflow
        </Button>
      </div>
      {questions.length > 0 && (
        <section className="mt-8" aria-labelledby="workflow-questions">
          <h2 id="workflow-questions" className="mb-2 text-small font-semibold text-attention">
            Waiting for your answer
          </h2>
          <div className="flex flex-col gap-3">
            {questions.map((q) => (
              <QuestionCard key={`${q.runId}-${q.stepId}`} question={q} onOpen={() => navigate({ name: 'workflow', id: q.workflowId })} />
            ))}
          </div>
        </section>
      )}
      {workflows.length === 0 ? (
        <EmptyState title="No workflows yet" body="Start with “Build a feature”: one agent works out the requirement, others build and test it, and you review the result." />
      ) : (
        <ul className="mt-8 divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-raised">
          {workflows.map((w) => (
            <Row key={w.id} workflow={w} waiting={questions.some((q) => q.workflowId === w.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ workflow: w, waiting }: { workflow: WorkflowSummary; waiting: boolean }) {
  const project = useApp((s) => s.projects.find((p) => p.id === w.projectId)?.name);
  const { navigate, openSide, prompt, confirm, closeHalf } = useApp.getState();
  async function rename() {
    const name = await prompt({ title: 'Rename workflow', label: 'Name', initial: w.name, confirmLabel: 'Rename' });
    if (name && (await attempt(() => call('workflows.update', { id: w.id, name })))) await loadWorkflows();
  }
  async function remove() {
    const ok = await confirm({ title: `Delete “${w.name}”?`, body: "The workflow and the record of its runs are deleted for good. The conversations of its agents and the files they changed are kept. This can't be undone.", confirmLabel: 'Delete workflow', danger: true });
    if (!ok) return;
    const done = await attempt(async () => {
      await call('workflows.remove', { id: w.id });
      return true;
    });
    if (!done) return;
    const { other, onRight } = useApp.getState();
    if (other?.name === 'workflow' && other.id === w.id) closeHalf(!onRight);
    forgetWorkflow(w.id);
    await loadWorkflows();
  }
  return (
    <li className="flex items-center gap-3 px-3 hover:bg-hover">
      <Lamp state={waiting ? 'needs-you' : w.lastRun ? runStates[w.lastRun.state].lamp : 'off'} />
      <button type="button" onClick={() => navigate({ name: 'workflow', id: w.id })} className="flex min-w-0 flex-1 flex-col py-2.5 text-left">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{w.name}</span>
          {project && <Tag>{project}</Tag>}
        </span>
        <span className="truncate text-small text-muted">{w.lastRun?.error ?? plural(w.stepCount, 'step')}</span>
      </button>
      <span className="flex-none text-right text-caption text-faint">
        {w.lastRun ? (
          <>
            <span className="text-muted">{waiting ? 'Needs you' : runStates[w.lastRun.state].label}</span>
            <br />
            {relativeTime(w.lastRun.finishedAt ?? w.lastRun.createdAt)}
          </>
        ) : (
          'Never run'
        )}
      </span>
      <Menu
        items={[
          { label: 'Open to the side', onSelect: () => openSide({ name: 'workflow', id: w.id }) },
          { label: 'Rename…', onSelect: () => void rename() },
          'separator',
          { label: 'Delete…', danger: true, onSelect: () => void remove() },
        ]}
        trigger={(toggle) => (
          <IconButton label={`Actions for ${w.name}`} size="sm" onClick={toggle}>
            <MoreHorizontal size={14} />
          </IconButton>
        )}
      />
    </li>
  );
}
