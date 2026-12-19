// The rules of a canvas, without any drawing: converting to and from the saved form, groups, and finding room for new cards.
// Groups don't nest. A card inside a group has its position measured from the group's corner.
import type { Edge, Node } from '@xyflow/react';
import type { CanvasColor, CanvasEdge, CanvasElement, CanvasElementKind, CanvasSide } from '@shared/types';

/** What a sidebar row carries while it is dragged onto a canvas. */
export const DRAG_TYPE = 'application/x-smurfy-card';

export interface CardData extends Record<string, unknown> {
  refId: string | null;
  content: string;
  color: CanvasColor | null;
}
/** "frame" is what the canvas library calls our groups; it uses the name "group" itself. */
export type CardNode = Node<CardData, 'conversation' | 'project' | 'note' | 'frame'>;
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SIZES: Record<CanvasElementKind, { w: number; h: number; minW: number; minH: number }> = {
  conversation: { w: 400, h: 460, minW: 300, minH: 160 },
  project: { w: 300, h: 132, minW: 220, minH: 110 },
  note: { w: 260, h: 180, minW: 140, minH: 80 },
  group: { w: 520, h: 400, minW: 200, minH: 140 },
};
const GROUP_PADDING = 28;
const GROUP_HEADER = 40;
const GAP = 24;

export const sizeOf = (n: CardNode) => ({ w: n.width ?? n.measured?.width ?? 200, h: n.height ?? n.measured?.height ?? 120 });

export function toNode(e: CanvasElement): CardNode {
  return {
    id: e.id,
    type: e.kind === 'group' ? 'frame' : e.kind,
    position: { x: e.x, y: e.y },
    width: e.w,
    height: e.h,
    data: { refId: e.refId, content: e.content, color: e.color },
    ...(e.parentId ? { parentId: e.parentId } : {}),
  };
}

/** Groups first: the library needs a parent before its children, and cards should lie on top of groups. */
export const inOrder = (nodes: CardNode[]): CardNode[] => [...nodes.filter((n) => n.type === 'frame'), ...nodes.filter((n) => n.type !== 'frame')];

export function toElements(nodes: CardNode[]): CanvasElement[] {
  const round = (n: number) => Math.round(n * 100) / 100;
  return inOrder(nodes).map((n, z) => {
    const { w, h } = sizeOf(n);
    return {
      id: n.id,
      kind: n.type === 'frame' ? 'group' : n.type!,
      refId: n.data.refId,
      content: n.data.content,
      color: n.data.color,
      x: round(n.position.x),
      y: round(n.position.y),
      w: round(w),
      h: round(h),
      z,
      parentId: n.parentId ?? null,
    };
  });
}

const SIDES: readonly string[] = ['top', 'right', 'bottom', 'left'] satisfies CanvasSide[];
const asSide = (handle: string | null | undefined) => (handle && SIDES.includes(handle) ? (handle as CanvasSide) : null);
export const toEdge = (e: CanvasEdge): Edge => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceSide, targetHandle: e.targetSide, label: e.label || undefined });
export const toSavedEdges = (edges: Edge[]): CanvasEdge[] =>
  edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceSide: asSide(e.sourceHandle),
    targetSide: asSide(e.targetHandle),
    label: typeof e.label === 'string' ? e.label : '',
  }));

/** Where a card is on the canvas itself, whatever group it is in. */
export function absolute(nodes: CardNode[], n: CardNode): Box {
  const parent = n.parentId ? nodes.find((p) => p.id === n.parentId) : undefined;
  return { x: n.position.x + (parent?.position.x ?? 0), y: n.position.y + (parent?.position.y ?? 0), ...sizeOf(n) };
}

function bounds(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

function outOfGroup(nodes: CardNode[], n: CardNode): CardNode {
  if (!n.parentId) return n;
  const { x, y } = absolute(nodes, n);
  const { parentId: _gone, ...rest } = n;
  return { ...rest, position: { x, y } };
}

/** Puts a new group around cards. Cards already in another group move over; groups themselves are left out. */
export function group(nodes: CardNode[], ids: Set<string>, groupId: string, name: string): CardNode[] {
  const members = nodes.filter((n) => ids.has(n.id) && n.type !== 'frame');
  if (members.length === 0) return nodes;
  const box = bounds(members.map((n) => absolute(nodes, n)));
  const origin = { x: box.x - GROUP_PADDING, y: box.y - GROUP_PADDING - GROUP_HEADER };
  const frame: CardNode = {
    id: groupId,
    type: 'frame',
    position: origin,
    width: box.w + GROUP_PADDING * 2,
    height: box.h + GROUP_PADDING * 2 + GROUP_HEADER,
    data: { refId: null, content: name, color: null },
    selected: true,
  };
  const memberIds = new Set(members.map((n) => n.id));
  return inOrder([
    frame,
    ...nodes.map((n) => {
      if (!memberIds.has(n.id)) return n.selected ? { ...n, selected: false } : n;
      const at = absolute(nodes, n);
      return { ...n, parentId: groupId, position: { x: at.x - origin.x, y: at.y - origin.y }, selected: false };
    }),
  ]);
}

/** Removes cards. Cards inside a removed group stay where they are, unless they are removed too. */
export function remove(nodes: CardNode[], ids: Set<string>): CardNode[] {
  return nodes.filter((n) => !ids.has(n.id)).map((n) => (n.parentId && ids.has(n.parentId) ? outOfGroup(nodes, n) : n));
}

/** After a drag: a card whose middle lies in a group joins it, and one dragged out leaves. Nothing moves on screen. */
export function regroup(nodes: CardNode[], dragged: Set<string>): CardNode[] {
  const frames = nodes.filter((n) => n.type === 'frame');
  let changed = false;
  const next = nodes.map((n) => {
    if (!dragged.has(n.id) || n.type === 'frame') return n;
    if (n.parentId && dragged.has(n.parentId)) return n; // moved along with its group
    const at = absolute(nodes, n);
    const middle = { x: at.x + at.w / 2, y: at.y + at.h / 2 };
    const home = frames.findLast((f) => {
      const { w, h } = sizeOf(f);
      return middle.x >= f.position.x && middle.x <= f.position.x + w && middle.y >= f.position.y && middle.y <= f.position.y + h;
    });
    if ((home?.id ?? undefined) === n.parentId) return n;
    changed = true;
    const free = outOfGroup(nodes, n);
    return home ? { ...free, parentId: home.id, position: { x: at.x - home.position.x, y: at.y - home.position.y } } : free;
  });
  return changed ? next : nodes;
}

/** The spot nearest to `wanted` (its middle) where a card of this size covers no other card. */
export function freeSpot(nodes: CardNode[], wanted: { x: number; y: number }, size: { w: number; h: number }): { x: number; y: number } {
  const taken = nodes.filter((n) => n.type !== 'frame').map((n) => absolute(nodes, n));
  const fits = (x: number, y: number) => taken.every((b) => x + size.w + GAP <= b.x || x >= b.x + b.w + GAP || y + size.h + GAP <= b.y || y >= b.y + b.h + GAP);
  const start = { x: Math.round(wanted.x - size.w / 2), y: Math.round(wanted.y - size.h / 2) };
  const [dx, dy] = [(size.w + GAP) / 2, (size.h + GAP) / 2];
  for (let ring = 0; ring <= 40; ring++) {
    // Right and down first, the way people read.
    const spots: [number, number][] = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) if (Math.max(Math.abs(i), Math.abs(j)) === ring) spots.push([i, j]);
    spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b) || b[0] + b[1] - (a[0] + a[1]));
    for (const [i, j] of spots) if (fits(start.x + i * dx, start.y + j * dy)) return { x: start.x + i * dx, y: start.y + j * dy };
  }
  return start;
}

/** Ticks or unticks the task on one line (counted from 1) of a note. */
export function toggleTask(text: string, line: number): string {
  const lines = text.split('\n');
  const current = lines[line - 1];
  if (current === undefined) return text;
  lines[line - 1] = current.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/, (_m, a: string, mark: string, b: string) => `${a}${mark === ' ' ? 'x' : ' '}${b}`);
  return lines.join('\n');
}
