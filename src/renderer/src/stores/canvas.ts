// Open canvases. Both halves of a split view, and focus, share one copy of each canvas, so they can't overwrite each other.
// Every change is saved a moment later, as a whole.
import type { Edge } from '@xyflow/react';
import { create } from 'zustand';
import type { Canvas, CanvasElementKind } from '@shared/types';
import { call } from '@/lib/api';
import { freeSpot, group, inOrder, regroup, remove, SIZES, toEdge, toElements, toNode, toSavedEdges, type CardNode } from '@/lib/canvasModel';
import { useApp } from './app';

interface Content {
  nodes: CardNode[];
  edges: Edge[];
}
export interface OpenCanvas extends Content {
  canvas: Canvas;
  past: Content[];
  future: Content[];
}

const SAVE_AFTER_MS = 400;
const MAX_UNDO = 60;

export const useCanvases = create<{ open: Record<string, OpenCanvas> }>(() => ({ open: {} }));

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let saving: Promise<void> = Promise.resolve();

const current = (id: string): OpenCanvas | undefined => useCanvases.getState().open[id];
const put = (id: string, patch: Partial<OpenCanvas>) =>
  useCanvases.setState((s) => {
    const before = s.open[id];
    return before ? { open: { ...s.open, [id]: { ...before, ...patch } } } : s;
  });

export async function openCanvas(id: string): Promise<void> {
  if (current(id)) return;
  const { canvas, elements, edges } = await call('canvases.open', { id });
  if (current(id)) return; // the other half of the window was faster
  useCanvases.setState((s) => ({ open: { ...s.open, [id]: { canvas, nodes: inOrder(elements.map(toNode)), edges: edges.map(toEdge), past: [], future: [] } } }));
}

export function forgetCanvas(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  useCanvases.setState((s) => {
    const { [id]: _gone, ...open } = s.open;
    return { open };
  });
}

function save(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const doc = current(id);
  if (!doc) return;
  const content = { id, elements: toElements(doc.nodes), edges: toSavedEdges(doc.edges) };
  // One after the other, so an older state can never arrive last.
  saving = saving
    .then(() => call('canvases.save', content))
    .catch((error: Error) => useApp.getState().toast(`The canvas couldn't be saved: ${error.message}`, { tone: 'error' }));
}
export function saveSoon(id: string): void {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => save(id), SAVE_AFTER_MS));
}
window.addEventListener('beforeunload', () => [...timers.keys()].forEach(save));

/** Remembers the canvas as it is, for undo. Call before a change. */
export function remember(id: string): void {
  const doc = current(id);
  if (doc) put(id, { past: [...doc.past.slice(1 - MAX_UNDO), { nodes: doc.nodes, edges: doc.edges }], future: [] });
}

/** Changes the canvas in one undoable step. */
export function change(id: string, make: (content: Content) => Partial<Content>): void {
  const doc = current(id);
  if (!doc) return;
  remember(id);
  put(id, make(doc));
  saveSoon(id);
}

/** For changes while something is being dragged or selected: no undo step of its own. */
export function follow(id: string, make: (content: Content) => Partial<Content>): void {
  const doc = current(id);
  if (doc) put(id, make(doc));
}

export function undo(id: string): void {
  const doc = current(id);
  const last = doc?.past.at(-1);
  if (!doc || !last) return;
  put(id, { ...last, past: doc.past.slice(0, -1), future: [...doc.future, { nodes: doc.nodes, edges: doc.edges }] });
  saveSoon(id);
}
export function redo(id: string): void {
  const doc = current(id);
  const next = doc?.future.at(-1);
  if (!doc || !next) return;
  put(id, { ...next, future: doc.future.slice(0, -1), past: [...doc.past, { nodes: doc.nodes, edges: doc.edges }] });
  saveSoon(id);
}

export interface NewCard {
  kind: CanvasElementKind;
  refId?: string;
  content?: string;
}

/** Adds a card with its middle near `near`, where it covers nothing. Returns its id. A conversation or project already there is returned instead. */
export function addCard(id: string, card: NewCard, near: { x: number; y: number }): string {
  const doc = current(id);
  const type = card.kind === 'group' ? ('frame' as const) : card.kind;
  const existing = card.refId ? doc?.nodes.find((n) => n.type === type && n.data.refId === card.refId) : undefined;
  const cardId = existing?.id ?? crypto.randomUUID();
  if (existing) {
    follow(id, ({ nodes }) => ({ nodes: nodes.map((n) => ({ ...n, selected: n.id === cardId })) }));
    return cardId;
  }
  const { w, h } = SIZES[card.kind];
  change(id, ({ nodes }) => ({
    nodes: regroup(
      inOrder([
        ...nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
        { id: cardId, type, position: freeSpot(nodes, near, { w, h }), width: w, height: h, selected: true, data: { refId: card.refId ?? null, content: card.content ?? '', color: null } },
      ]),
      new Set([cardId]),
    ),
  }));
  return cardId;
}

/** Adds a card to a canvas that may not be open, below what is there. */
export async function addToCanvas(id: string, card: NewCard): Promise<void> {
  await openCanvas(id);
  const nodes = current(id)?.nodes.filter((n) => !n.parentId) ?? [];
  const bottom = Math.max(0, ...nodes.map((n) => n.position.y + (n.height ?? 0)));
  const left = nodes.length > 0 ? Math.min(...nodes.map((n) => n.position.x)) : 0;
  addCard(id, card, { x: left + SIZES[card.kind].w / 2, y: bottom + SIZES[card.kind].h / 2 + 40 });
}

export const removeCards = (id: string, ids: string[]): void => {
  const gone = new Set(ids);
  change(id, ({ nodes, edges }) => ({ nodes: remove(nodes, gone), edges: edges.filter((e) => !gone.has(e.id) && !gone.has(e.source) && !gone.has(e.target)) }));
};

export const updateCard = (id: string, cardId: string, data: Partial<CardNode['data']>): void =>
  change(id, ({ nodes }) => ({ nodes: nodes.map((n) => (n.id === cardId ? { ...n, data: { ...n.data, ...data } } : n)) }));

export const groupCards = (id: string, ids: string[], name: string): void => change(id, ({ nodes }) => ({ nodes: group(nodes, new Set(ids), crypto.randomUUID(), name) }));
