// One workflow: draw it on the left, fill in the chosen step on the right. While it runs, the same picture shows how far it is.
import { ReactFlowProvider } from '@xyflow/react';
import { Bot, ChevronDown, FolderGit2, Pencil, Play, Plus, Redo2, SquareTerminal, Trash2, Undo2, UserCheck } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { WorkflowRun, WorkflowRunDoc, WorkflowStep, WorkflowStepKind } from '@shared/types';
import { inOrder, problems } from '@shared/workflow';
import { call, on } from '@/lib/api';
import { plural, relativeTime } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { addStep, change, connect, loadWorkflows, openWorkflow, redo, removeParts, saveNow, undo, updateStep, useWorkflows } from '@/stores/workflows';
import { Button, EmptyState, IconButton, Menu } from '@/components/ui';
import { runStates } from '@/components/workflow/common';
import { Flow, START } from '@/components/workflow/Flow';
import { RunPanel } from '@/components/workflow/RunPanel';
import { StepEditor } from '@/components/workflow/StepEditor';

const none = new Set<string>();

export function WorkflowPage({ id }: { id: string }) {
  const doc = useWorkflows((s) => s.open[id]);
  const workflow = useApp((s) => s.workflows.find((w) => w.id === id));
  const projects = useApp((s) => s.projects);
  const input = useWorkflows((s) => s.inputs[id] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  /** The run that is shown, or null while editing. undefined: not decided yet. */
  const [viewing, setViewing] = useState<string | null | undefined>(undefined);
  const [run, setRun] = useState<WorkflowRunDoc | null>(null);
  const [selected, setSelected] = useState<Set<string>>(none);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => void openWorkflow(id).catch((e: Error) => setError(e.message)), [id]);
  useEffect(() => {
    const load = () =>
      void call('workflows.runs', { id }).then(
        (list) => {
          setRuns(list);
          setViewing((v) => (v === undefined ? (list.find((r) => r.state === 'running')?.id ?? null) : v));
        },
        () => undefined,
      );
    load();
    return on('workflows.changed', (e) => void (e.workflowId === id && load()));
  }, [id]);
  useEffect(() => {
    if (!viewing) return setRun(null);
    let live = true;
    const load = () => void call('workflows.run', { runId: viewing }).then((r) => live && setRun(r), () => live && setViewing(null));
    load();
    const stops = [on('workflows.changed', (e) => void (e.runId === viewing && load())), on('agents.changed', load)];
    return () => {
      live = false;
      stops.forEach((stop) => stop());
    };
  }, [viewing]);

  const missing = useMemo(() => (doc ? problems(doc.steps, doc.links) : []), [doc]);
  const broken = useMemo(() => new Set(missing.flatMap((p) => p.stepId ?? [])), [missing]);
  const onMove = useCallback(
    (positions: Map<string, { x: number; y: number }>) =>
      change(id, (c) => ({ steps: c.steps.map((s) => ({ ...s, ...(positions.get(s.id) ?? {}) })) })),
    [id],
  );
  const onConnect = useCallback((a: string, b: string) => connect(id, a, b), [id]);

  if (error) {
    return (
      <div className="px-10 pt-10">
        <EmptyState title="Couldn't open this workflow" body={error} />
      </div>
    );
  }
  if (!doc || !workflow || viewing === undefined) return null;

  const showRun = viewing !== null && run?.run.id === viewing ? run : null;
  const step = !showRun && selected.size === 1 ? doc.steps.find((s) => selected.has(s.id)) : undefined;
  const active = runs.find((r) => r.state === 'running');

  const show = (runId: string | null) => {
    setSelected(none);
    setViewing(runId);
  };
  const add = (kind: WorkflowStepKind) => setSelected(new Set([addStep(id, kind, step?.id ?? null)]));
  const removeSelected = () => {
    const ids = new Set([...selected].filter((x) => x !== START));
    if (ids.size > 0) removeParts(id, ids);
    setSelected(none);
    root.current?.focus({ preventScroll: true });
  };
  async function start() {
    setBusy(true);
    const started = await attempt(async () => {
      await saveNow(id);
      return call('workflows.start', { id, input });
    });
    setBusy(false);
    if (!started) return;
    useWorkflows.setState((s) => ({ inputs: { ...s.inputs, [id]: '' } }));
    show(started.id);
  }
  function onKeyDown(e: KeyboardEvent) {
    if (showRun || (e.target as HTMLElement).closest('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const action = k === 'delete' || k === 'backspace' ? removeSelected : mod && k === 'z' && !e.shiftKey ? () => undo(id) : mod && (k === 'y' || (k === 'z' && e.shiftKey)) ? () => redo(id) : null;
    if (!action) return;
    e.preventDefault();
    action();
  }

  return (
    <div ref={root} tabIndex={-1} onKeyDown={onKeyDown} className="@container flex h-full flex-col outline-none">
      <header className="flex min-h-11 flex-none flex-wrap items-center gap-1.5 border-b border-line py-1.5 pr-8 pl-3">
        {showRun ? (
          <Button size="sm" icon={<Pencil size={13} />} onClick={() => show(null)}>
            Edit the workflow
          </Button>
        ) : (
          <>
            <Menu
              align="start"
              items={[
                { label: 'Agent', detail: 'An AI agent with a task of its own', icon: <Bot size={14} />, onSelect: () => add('agent') },
                { label: 'Command', detail: 'A command in the project folder, such as your tests', icon: <SquareTerminal size={14} />, onSelect: () => add('command') },
                { label: 'Your approval', detail: 'Waits until you say yes', icon: <UserCheck size={14} />, onSelect: () => add('approval') },
              ]}
              trigger={(toggle) => (
                <Button size="sm" icon={<Plus size={14} />} onClick={toggle}>
                  Add step
                </Button>
              )}
            />
            <IconButton label="Undo (Ctrl Z)" size="sm" disabled={doc.past.length === 0} onClick={() => undo(id)}>
              <Undo2 size={14} />
            </IconButton>
            <IconButton label="Redo (Ctrl Y)" size="sm" disabled={doc.future.length === 0} onClick={() => redo(id)}>
              <Redo2 size={14} />
            </IconButton>
            {selected.size > 0 && !selected.has(START) && !step && (
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={removeSelected}>
                {doc.links.some((l) => selected.has(l.id)) ? 'Remove arrow' : `Remove ${plural(selected.size, 'step')}`}
              </Button>
            )}
          </>
        )}
        <span className="flex-1" />
        <Menu
          items={projects.map((p) => ({
            label: p.name,
            checked: p.id === workflow.projectId,
            disabled: active !== undefined,
            onSelect: () => void attempt(() => call('workflows.update', { id, projectId: p.id })).then(() => loadWorkflows()),
          }))}
          trigger={(toggle) => (
            <Button size="sm" variant="ghost" icon={<FolderGit2 size={13} />} title="The project this workflow works in" onClick={toggle}>
              {projects.find((p) => p.id === workflow.projectId)?.name ?? 'Choose a project'}
            </Button>
          )}
        />
        {runs.length > 0 && (
          <Menu
            items={runs.slice(0, 20).map((r) => ({ label: `${runStates[r.state].label}, ${relativeTime(r.createdAt)}`, detail: r.input.split('\n')[0]?.slice(0, 80) || 'No requirement', checked: r.id === viewing, onSelect: () => show(r.id) }))}
            trigger={(toggle) => (
              <Button size="sm" variant="ghost" onClick={toggle}>
                Runs <ChevronDown size={12} />
              </Button>
            )}
          />
        )}
        {!showRun &&
          (active ? (
            <Button size="sm" variant="primary" onClick={() => show(active.id)}>
              Show the run
            </Button>
          ) : (
            <Button
              size="sm"
              icon={<Play size={12} />}
              onClick={() => {
                setSelected(new Set([START]));
                requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-requirement]')?.focus());
              }}
            >
              Run
            </Button>
          ))}
      </header>
      {/* Beside each other where there is room, otherwise below each other, as in a split view. */}
      <div className="flex min-h-0 flex-1 flex-col @min-[700px]:flex-row">
        <div className="relative min-h-0 min-w-0 flex-1">
          <ReactFlowProvider key={viewing ?? 'edit'}>
            {showRun ? (
              <Flow steps={showRun.steps} links={showRun.links} states={showRun.states} broken={none} requirement={showRun.run.input} selected={selected} onSelect={setSelected} />
            ) : (
              viewing === null && <Flow steps={doc.steps} links={doc.links} states={null} broken={broken} requirement={input} selected={selected} onSelect={setSelected} onMove={onMove} onConnect={onConnect} />
            )}
          </ReactFlowProvider>
        </div>
        <aside aria-label={showRun ? 'This run' : 'Details'} className="h-1/2 flex-none overflow-y-auto border-t border-line @min-[700px]:h-auto @min-[700px]:w-[340px] @min-[700px]:border-t-0 @min-[700px]:border-l">
          {showRun ? (
            <RunPanel doc={showRun} stepId={[...selected][0] ?? null} onStep={(s) => setSelected(s ? new Set([s]) : none)} />
          ) : step ? (
            <StepEditor key={step.id} step={step} steps={doc.steps} links={doc.links} onChange={(patch) => updateStep(id, step.id, patch)} onRemove={removeSelected} />
          ) : (
            <StartPanel
              input={input}
              onInput={(text) => useWorkflows.setState((s) => ({ inputs: { ...s.inputs, [id]: text } }))}
              steps={inOrder(doc.steps, doc.links)}
              project={projects.find((p) => p.id === workflow.projectId)?.name ?? null}
              missing={missing}
              running={active !== undefined}
              busy={busy}
              onStart={() => void start()}
              onStep={(s) => setSelected(new Set([s]))}
            />
          )}
        </aside>
      </div>
    </div>
  );
}

interface StartPanelProps {
  input: string;
  onInput: (text: string) => void;
  steps: WorkflowStep[];
  project: string | null;
  missing: ReturnType<typeof problems>;
  running: boolean;
  busy: boolean;
  onStart: () => void;
  onStep: (id: string) => void;
}

/** The requirement, and exactly what starting will set off. */
function StartPanel({ input, onInput, steps, project, missing, running, busy, onStart, onStep }: StartPanelProps) {
  const field = useId();
  const agents = steps.filter((s) => s.kind === 'agent');
  const editors = agents.filter((s) => s.permissionMode !== 'read-only');
  const alone = steps.filter((s) => s.kind === 'command' && !s.askFirst);
  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <label htmlFor={field} className="mb-1.5 block text-small font-semibold text-muted">
          What do you want?
        </label>
        <textarea
          id={field}
          data-requirement
          value={input}
          onChange={(e) => onInput(e.target.value)}
          rows={7}
          maxLength={20000}
          placeholder="Customers can save products to a wishlist and see it on their account page."
          className="w-full resize-y rounded-[var(--radius-control)] border border-line bg-raised px-2.5 py-2 leading-5 outline-none placeholder:text-faint focus:border-accent"
        />
        <p className="mt-1.5 text-small text-faint">Every agent in the workflow gets this.</p>
      </div>
      {missing.length > 0 || !project ? (
        <section aria-label="Before you can start">
          <h3 className="mb-1 text-small font-semibold text-attention">Before you can start</h3>
          <ul className="flex flex-col gap-1">
            {!project && <li>Choose a project at the top.</li>}
            {missing.map((p) => (
              <li key={p.message}>
                {p.stepId ? (
                  <button type="button" onClick={() => onStep(p.stepId!)} className="text-left hover:underline">
                    {p.message}
                  </button>
                ) : (
                  p.message
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <div className="flex flex-col gap-1.5 text-small text-muted">
          <p>
            Starts {plural(agents.length, 'agent')} in {project}, one after the other unless steps are side by side. Each uses your plan.
            {editors.length > 0 && ` ${editors.length === 1 ? 'One' : editors.length} may change files.`}
          </p>
          {alone.length > 0 && (
            <div>
              <p>Runs without asking:</p>
              <ul className="mt-1 flex flex-col gap-0.5 font-mono text-text">
                {alone.map((s) => (
                  <li key={s.id} className="wrap-anywhere">
                    {s.instructions}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <Button variant="primary" icon={<Play size={13} />} disabled={busy || running || missing.length > 0 || !project} onClick={onStart}>
        {running ? 'Already running' : 'Start the workflow'}
      </Button>
    </div>
  );
}
