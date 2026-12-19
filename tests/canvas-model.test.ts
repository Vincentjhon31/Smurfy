import { describe, expect, it } from 'vitest';
import { absolute, freeSpot, group, regroup, remove, toElements, toggleTask, toNode, type CardNode } from '../src/renderer/src/lib/canvasModel';

const card = (id: string, x: number, y: number, extra: Partial<CardNode> = {}): CardNode => ({ id, type: 'note', position: { x, y }, width: 100, height: 100, data: { refId: null, content: '', color: null }, ...extra });
const at = (nodes: CardNode[], id: string) => {
  const { x, y } = absolute(nodes, nodes.find((n) => n.id === id)!);
  return [x, y];
};

describe('groups', () => {
  const grouped = () => group([card('a', 0, 0), card('b', 300, 50), card('c', 1000, 1000)], new Set(['a', 'b']), 'g', 'Backend');

  it('go around their cards without moving them', () => {
    const nodes = grouped();
    expect(nodes[0]).toMatchObject({ id: 'g', type: 'frame', data: { content: 'Backend' } });
    expect([at(nodes, 'a'), at(nodes, 'b'), at(nodes, 'c')]).toEqual([[0, 0], [300, 50], [1000, 1000]]);
    expect(nodes.filter((n) => n.parentId === 'g').map((n) => n.id)).toEqual(['a', 'b']);
    const g = nodes[0]!;
    expect(g.position.x).toBeLessThan(0);
    expect(g.position.x + g.width!).toBeGreaterThan(400);
  });

  it('can be removed without losing or moving their cards', () => {
    const nodes = remove(grouped(), new Set(['g']));
    expect(nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(nodes.some((n) => n.parentId)).toBe(false);
    expect(at(nodes, 'b')).toEqual([300, 50]);
    expect(remove(grouped(), new Set(['g', 'a'])).map((n) => n.id)).toEqual(['b', 'c']);
  });

  it('take in cards dropped on them and let go of cards dragged out', () => {
    let nodes = grouped();
    nodes = nodes.map((n) => (n.id === 'c' ? { ...n, position: { x: 150, y: 20 } } : n));
    nodes = regroup(nodes, new Set(['c']));
    expect(nodes.find((n) => n.id === 'c')!.parentId).toBe('g');
    expect(at(nodes, 'c')).toEqual([150, 20]);
    nodes = nodes.map((n) => (n.id === 'a' ? { ...n, position: { x: 5000, y: 0 } } : n));
    const before = at(nodes, 'a');
    nodes = regroup(nodes, new Set(['a']));
    expect(nodes.find((n) => n.id === 'a')!.parentId).toBeUndefined();
    expect(at(nodes, 'a')).toEqual(before);
    expect(regroup(nodes, new Set(['g', 'b']))).toBe(nodes); // a group dragged with its cards changes nothing
  });

  it('move a card over from another group', () => {
    const nodes = group(grouped(), new Set(['b', 'c']), 'h', 'Other');
    expect(nodes.find((n) => n.id === 'b')!.parentId).toBe('h');
    expect(at(nodes, 'b')).toEqual([300, 50]);
    expect(group(nodes, new Set(['g', 'h']), 'x', 'None')).toBe(nodes); // groups don't nest
  });
});

describe('saving', () => {
  it('round trips, with groups before their cards', () => {
    const nodes = [card('a', 1.234567, 2, { parentId: 'g' }), card('g', 10, 20, { type: 'frame' })];
    const saved = toElements(nodes);
    expect(saved.map((e) => [e.id, e.kind, e.z])).toEqual([['g', 'group', 0], ['a', 'note', 1]]);
    expect(saved[1]).toMatchObject({ x: 1.23, parentId: 'g', w: 100 });
    expect(toElements(saved.map(toNode))).toEqual(saved);
  });
});

describe('room for new cards', () => {
  it('uses the wanted spot when it is free, and otherwise one that covers nothing', () => {
    expect(freeSpot([], { x: 50, y: 50 }, { w: 100, h: 100 })).toEqual({ x: 0, y: 0 });
    const nodes: CardNode[] = [];
    for (let i = 0; i < 30; i++) nodes.push(card(`n${i}`, ...(Object.values(freeSpot(nodes, { x: 0, y: 0 }, { w: 100, h: 100 })) as [number, number])));
    for (const a of nodes) for (const b of nodes) if (a !== b) expect(Math.abs(a.position.x - b.position.x) >= 100 || Math.abs(a.position.y - b.position.y) >= 100).toBe(true);
  });
});

describe('tasks in notes', () => {
  it('ticks one line and leaves everything else alone', () => {
    const text = '# Plan\n- [ ] one\n  1. [x] two\n[ ] not a task';
    expect(toggleTask(text, 2)).toBe('# Plan\n- [x] one\n  1. [x] two\n[ ] not a task');
    expect(toggleTask(text, 3)).toBe('# Plan\n- [ ] one\n  1. [ ] two\n[ ] not a task');
    expect(toggleTask(text, 4)).toBe(text);
    expect(toggleTask(text, 99)).toBe(text);
  });
});
