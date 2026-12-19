// The rules of a workflow: what order its steps run in, and what is missing before it can start.
// Used by the editor and by the engine, so they can't disagree.
import type { StepCheck, WorkflowLink, WorkflowStep, WorkflowStepKind } from './types';

export const MAX_STEPS = 60;

/** Every step that leads to `id`, however far back. */
export function before(id: string, links: WorkflowLink[]): Set<string> {
  return follow(id, links, (l) => [l.target, l.source]);
}
/** Every step that comes after `id`, however far on. */
export function after(id: string, links: WorkflowLink[]): Set<string> {
  return follow(id, links, (l) => [l.source, l.target]);
}
function follow(id: string, links: WorkflowLink[], ends: (l: WorkflowLink) => [string, string]): Set<string> {
  const found = new Set<string>();
  const queue = [id];
  while (queue.length > 0) {
    const at = queue.pop()!;
    for (const l of links) {
      const [from, to] = ends(l);
      if (from === at && !found.has(to)) {
        found.add(to);
        queue.push(to);
      }
    }
  }
  return found;
}

/** Whether a new arrow is allowed: no arrow to itself, no second one between the same steps, and no circle. */
export function mayLink(source: string, target: string, links: WorkflowLink[]): boolean {
  return source !== target && !links.some((l) => l.source === source && l.target === target) && !after(target, links).has(source);
}

export const hasCircle = (links: WorkflowLink[]): boolean => links.some((l) => l.source === l.target || after(l.target, links).has(l.source));

/** Steps in an order in which each comes after everything it waits for. */
export function inOrder(steps: WorkflowStep[], links: WorkflowLink[]): WorkflowStep[] {
  const left = [...steps].sort((a, b) => a.y - b.y || a.x - b.x);
  const done = new Set<string>();
  const ordered: WorkflowStep[] = [];
  while (left.length > 0) {
    const i = left.findIndex((s) => links.every((l) => l.target !== s.id || done.has(l.source)));
    const [next] = left.splice(Math.max(0, i), 1);
    done.add(next!.id);
    ordered.push(next!);
  }
  return ordered;
}

export interface Problem {
  stepId: string | null;
  message: string;
}

/** What has to be filled in before the workflow can start. */
export function problems(steps: WorkflowStep[], links: WorkflowLink[]): Problem[] {
  if (steps.length === 0) return [{ stepId: null, message: 'Add a step first.' }];
  if (hasCircle(links)) return [{ stepId: null, message: 'The arrows go in a circle. Use “send it back” on a step instead.' }];
  const found: Problem[] = [];
  for (const s of inOrder(steps, links)) {
    const add = (message: string) => found.push({ stepId: s.id, message: `“${s.title}” ${message}` });
    if (!s.instructions.trim() && s.kind === 'agent') add('needs instructions.');
    if (!s.instructions.trim() && s.kind === 'command') add('needs a command.');
    for (const c of s.checks) {
      if (c.type === 'contains' && !c.text.trim()) add('checks for a text, but the text is empty.');
      if (c.type === 'file' && !c.path.trim()) add('checks for a file, but none is named.');
      if (c.type === 'changes' && s.permissionMode === 'read-only') add('must change files, but may only read them.');
    }
    if (s.onFail.then === 'back' && (!s.onFail.backTo || !before(s.id, links).has(s.onFail.backTo))) add('sends work back, but not to a step before it.');
  }
  return found;
}

/** Checks that make sense for a kind of step. A command already counts as failed unless it ends with code 0. */
export const CHECKS: Record<WorkflowStepKind, StepCheck['type'][]> = {
  agent: ['confirmed', 'changes', 'contains', 'file', 'approval'],
  command: ['contains', 'file', 'approval'],
  approval: [],
};

const names: Record<WorkflowStepKind, string> = { agent: 'Agent', command: 'Command', approval: 'Your approval' };

export function newStep(kind: WorkflowStepKind, patch: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    id: crypto.randomUUID(),
    kind,
    title: names[kind],
    x: 0,
    y: 0,
    instructions: '',
    permissionMode: 'read-only',
    model: null,
    effort: null,
    providerId: null,
    accountId: null,
    checks: kind === 'agent' ? [{ type: 'confirmed' }] : [],
    onFail: { retries: kind === 'agent' ? 1 : 0, then: 'stop', backTo: null, backTimes: 2 },
    // A command does exactly what it says, at once. The user can switch this off for harmless ones, such as tests.
    askFirst: kind === 'command',
    timeoutMinutes: 10,
    ...patch,
  };
}

export const STEP_W = 250;
export const STEP_H = 92;
export const STEP_GAP = 64;

/** A requirement, worked out, built, tested and reviewed. The user fills in the requirement when starting it. */
export function featureTemplate(): { steps: WorkflowStep[]; links: WorkflowLink[] } {
  const steps = [
    newStep('agent', {
      title: 'Requirements analysis',
      instructions: 'Read the relevant parts of this project and turn the requirement into a short plan: what has to change in the backend and in the frontend, which files are involved, and how to check that it works. Do not change any files.',
    }),
    newStep('agent', {
      title: 'Backend',
      permissionMode: 'edit-files',
      instructions: "Do the backend part of the plan. Follow the project's existing style. Leave the frontend to the next step, and report what it needs to know, such as routes and field names.",
    }),
    newStep('agent', {
      title: 'Frontend',
      permissionMode: 'edit-files',
      instructions: "Do the frontend part of the plan, using what the backend step reported. Follow the project's existing design and style.",
    }),
    newStep('agent', {
      title: 'Testing',
      permissionMode: 'edit-files',
      instructions: 'Check that the requirement is met. Write or update tests for it and run them. Do not fix problems in the application yourself: if something is wrong, report exactly what, where, and how to reproduce it, and say that the step could not be completed.',
    }),
    newStep('approval', { title: 'Final review', instructions: 'Look at the changes and try them. Do they meet the requirement?' }),
  ].map((s, i) => ({ ...s, x: 0, y: i * (STEP_H + STEP_GAP) }));
  const backend = steps[1]!.id;
  steps[3]!.onFail = { retries: 0, then: 'back', backTo: backend, backTimes: 2 };
  steps[4]!.onFail = { retries: 0, then: 'back', backTo: backend, backTimes: 2 };
  return { steps, links: steps.slice(1).map((s, i) => ({ id: crypto.randomUUID(), source: steps[i]!.id, target: s.id })) };
}
