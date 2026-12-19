// Workflows being edited. Both halves of a split view share one copy. Changes are saved a moment later, as a whole.
import { create } from 'zustand';
import type { Workflow, WorkflowLink, WorkflowQuestion, WorkflowStep, WorkflowStepKind } from '@shared/types';
import { after, mayLink, newStep, STEP_GAP, STEP_H, STEP_W } from '@shared/workflow';
import { call } from '@/lib/api';
import { useApp } from './app';

interface Content {
  steps: WorkflowStep[];
  links: WorkflowLink[];
}
interface OpenWorkflow extends Content {
  past: Content[];
  future: Content[];
}

const SAVE_AFTER_MS = 400;
const MAX_UNDO = 60;
/** Typing in one box is one undo step, unless you pause this long. */
const SAME_EDIT_MS = 1500;

export const useWorkflows = create<{
  open: Record<string, OpenWorkflow>;
  questions: WorkflowQuestion[];
  /** What was typed as the requirement but not started yet. */
  inputs: Record<string, string>;
}>(() => ({ open: {}, questions: [], inputs: {} }));

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let lastEdit = { tag: '', at: 0 };

const current = (id: string) => useWorkflows.getState().open[id];
const put = (id: string, doc: OpenWorkflow) => useWorkflows.setState((s) => ({ open: { ...s.open, [id]: doc } }));

/** The names and last runs in the sidebar and lists, and what waits for the user. */
export async function loadWorkflows(): Promise<void> {
  const [workflows, questions] = await Promise.all([call('workflows.list'), call('workflows.questions')]);
  useApp.setState({ workflows });
  useWorkflows.setState({ questions });
}

export async function openWorkflow(id: string): Promise<void> {
  if (current(id)) return;
  const { steps, links } = await call('workflows.open', { id });
  if (!current(id)) put(id, { steps, links, past: [], future: [] });
}

export function forgetWorkflow(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  useWorkflows.setState((s) => {
    const { [id]: _gone, ...open } = s.open;
    return { open };
  });
}

/** Saves now. Called before a start, so the run uses what is on the screen. */
export async function saveNow(id: string): Promise<void> {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const doc = current(id);
  if (doc) await call('workflows.save', { id, steps: doc.steps.map((s) => ({ ...s, title: s.title.trim() || 'Step' })), links: doc.links });
}
const trySave = (id: string) => void saveNow(id).catch((e: Error) => useApp.getState().toast(`The workflow couldn't be saved: ${e.message}`, { tone: 'error' }));
function saveSoon(id: string): void {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => trySave(id), SAVE_AFTER_MS));
}
window.addEventListener('beforeunload', () => [...timers.keys()].forEach(trySave));

/** `tag` names an edit that goes on for a while, such as typing in one box. */
export function change(id: string, make: (c: Content) => Partial<Content>, tag = ''): void {
  const doc = current(id);
  if (!doc) return;
  const same = tag !== '' && tag === lastEdit.tag && Date.now() - lastEdit.at < SAME_EDIT_MS;
  lastEdit = { tag, at: Date.now() };
  const { steps, links } = doc;
  put(id, { steps, links, ...make(doc), past: same ? doc.past : [...doc.past.slice(1 - MAX_UNDO), { steps, links }], future: [] });
  saveSoon(id);
}
function travel(id: string, from: 'past' | 'future', to: 'past' | 'future'): void {
  const doc = current(id);
  const target = doc?.[from].at(-1);
  if (!doc || !target) return;
  lastEdit = { tag: '', at: 0 };
  put(id, { ...doc, ...target, [from]: doc[from].slice(0, -1), [to]: [...doc[to], { steps: doc.steps, links: doc.links }] });
  saveSoon(id);
}
export const undo = (id: string) => travel(id, 'past', 'future');
export const redo = (id: string) => travel(id, 'future', 'past');

export const updateStep = (id: string, stepId: string, patch: Partial<WorkflowStep>): void =>
  change(id, (c) => ({ steps: c.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)) }), `${stepId}:${Object.keys(patch).join()}`);

/** Puts a step into the chain after `afterId`, or after the lowest one. What came next comes after the new step. Returns its id. */
export function addStep(id: string, kind: WorkflowStepKind, afterId: string | null): string {
  const doc = current(id)!;
  const anchor = doc.steps.find((s) => s.id === afterId) ?? [...doc.steps].sort((a, b) => b.y - a.y)[0];
  const step = newStep(kind, { x: anchor?.x ?? 0, y: anchor ? anchor.y + STEP_H + STEP_GAP : 0 });
  const later = anchor ? after(anchor.id, doc.links) : new Set<string>();
  // Room is made only if something is in the way.
  const crowded = doc.steps.some((s) => s.id !== anchor?.id && Math.abs(s.x - step.x) < STEP_W + 16 && Math.abs(s.y - step.y) < STEP_H + 24);
  change(id, (c) => ({
    steps: [...c.steps.map((s) => (crowded && later.has(s.id) ? { ...s, y: s.y + STEP_H + STEP_GAP } : s)), step],
    links: anchor ? [...c.links.map((l) => (l.source === anchor.id ? { ...l, source: step.id } : l)), { id: crypto.randomUUID(), source: anchor.id, target: step.id }] : c.links,
  }));
  return step.id;
}

/** Removes steps and arrows. What came before a removed step is connected to what came after it, so a chain stays a chain. */
export function removeParts(id: string, ids: Set<string>): void {
  change(id, (c) => {
    let links = c.links.filter((l) => !ids.has(l.id));
    for (const gone of c.steps.filter((s) => ids.has(s.id))) {
      const sources = links.filter((l) => l.target === gone.id).map((l) => l.source);
      const targets = links.filter((l) => l.source === gone.id).map((l) => l.target);
      links = links.filter((l) => l.source !== gone.id && l.target !== gone.id);
      for (const source of sources) for (const target of targets) if (mayLink(source, target, links)) links.push({ id: crypto.randomUUID(), source, target });
    }
    const steps = c.steps
      .filter((s) => !ids.has(s.id))
      .map((s) => (s.onFail.backTo && ids.has(s.onFail.backTo) ? { ...s, onFail: { ...s.onFail, then: 'stop' as const, backTo: null } } : s));
    return { steps, links };
  });
}

export function connect(id: string, source: string, target: string): void {
  if (!mayLink(source, target, current(id)?.links ?? [])) return;
  change(id, (c) => ({ links: [...c.links, { id: crypto.randomUUID(), source, target }] }));
}

export const projectOf = (w: Workflow | undefined) => useApp.getState().projects.find((p) => p.id === w?.projectId);
