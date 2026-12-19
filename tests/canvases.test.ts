import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ipcInputs } from '@shared/ipc';
import type { CanvasEdge, CanvasElement } from '@shared/types';
import { createTestApp, type TestApp } from './helpers';

let app: TestApp;
beforeEach(() => {
  app = createTestApp();
});
afterEach(() => app.close());

const element = (patch: Partial<CanvasElement> = {}): CanvasElement => ({ id: randomUUID(), kind: 'note', refId: null, content: '', color: null, x: 0, y: 0, w: 200, h: 100, z: 0, parentId: null, ...patch });
const edge = (source: string, target: string): CanvasEdge => ({ id: randomUUID(), source, target, sourceSide: 'right', targetSide: 'left', label: '' });

describe('canvases', () => {
  it('saves and restores cards, groups, arrows and the view', () => {
    const { canvases } = app.services;
    const { id } = canvases.create('Checkout', null);
    const group = element({ kind: 'group', content: 'Backend', w: 600, h: 400 });
    const note = element({ content: '# Plan', color: 'amber', x: 12.5, y: -40, parentId: group.id });
    const arrow = { ...edge(group.id, note.id), label: 'then' };
    canvases.save(id, [group, note], [arrow]);
    canvases.saveViewport(id, { x: -120.25, y: 33, zoom: 0.5 });
    const doc = canvases.open(id);
    expect(doc.elements).toEqual([group, { ...note, z: 1 }]);
    expect(doc.edges).toEqual([arrow]);
    expect(doc.canvas).toMatchObject({ name: 'Checkout', viewX: -120.25, viewY: 33, viewZoom: 0.5 });
    expect(canvases.list().map((c) => c.id)).toEqual([id]);
  });

  it('replaces what was there, and drops arrows and groups that point nowhere', () => {
    const { canvases } = app.services;
    const { id } = canvases.create('A', null);
    const [a, b] = [element(), element()];
    canvases.save(id, [a, b], [edge(a.id, b.id)]);
    canvases.save(id, [{ ...a, x: 5, parentId: randomUUID() }], [edge(a.id, b.id)]);
    expect(canvases.open(id)).toMatchObject({ elements: [{ id: a.id, x: 5, parentId: null }], edges: [] });
    canvases.save(id, [], []);
    expect(canvases.open(id).elements).toEqual([]);
  });

  it('never lets one canvas take over cards of another, and then changes nothing', () => {
    const { canvases } = app.services;
    const [one, two] = [canvases.create('One', null).id, canvases.create('Two', null).id];
    const note = element({ content: 'mine' });
    const other = element();
    canvases.save(one, [note], []);
    canvases.save(two, [other], []);
    expect(() => canvases.save(two, [{ ...note, content: 'stolen' }], [])).toThrow(/another canvas/);
    expect(canvases.open(one).elements[0]!.content).toBe('mine');
    expect(canvases.open(two).elements[0]!.id).toBe(other.id);
    expect(() => canvases.save(one, [note, note], [])).toThrow(/same id/);
  });

  it('keeps conversations when a canvas is deleted, and canvases when a project is removed', async () => {
    const { canvases, conversations, projects } = app.services;
    const project = await projects.create('P', app.dir);
    const c = conversations.create({ projectId: project.id, permissionMode: 'read-only' });
    const { id } = canvases.create('A', project.id);
    canvases.save(id, [element({ kind: 'conversation', refId: c.id })], []);
    projects.remove(project.id);
    expect(canvases.get(id).projectId).toBeNull();
    canvases.remove(id);
    expect(conversations.get(c.id).id).toBe(c.id);
    expect((app.ctx.sqlite.prepare('select count(*) as n from canvas_elements').get() as { n: number }).n).toBe(0);
    expect(() => canvases.open(id)).toThrow(/no longer exists/);
  });

  it('saves a large canvas quickly', () => {
    const { canvases } = app.services;
    const { id } = canvases.create('Large', null);
    const elements = Array.from({ length: 1000 }, (_, i) => element({ x: i * 10, content: 'x'.repeat(500) }));
    const started = performance.now();
    canvases.save(id, elements, elements.slice(1).map((e, i) => edge(elements[i]!.id, e.id)));
    expect(performance.now() - started).toBeLessThan(5000); // normally well under a second; other tests may keep the computer busy
    expect(canvases.open(id).elements).toHaveLength(1000);
  });

  it('refuses positions and sizes that make no sense', () => {
    const ok = { id: randomUUID(), elements: [element()], edges: [] };
    expect(ipcInputs['canvases.save'].safeParse(ok).success).toBe(true);
    for (const bad of [{ x: Infinity }, { x: NaN }, { w: 0 }, { kind: 'script' }, { color: 'url(x)' }]) {
      expect(ipcInputs['canvases.save'].safeParse({ ...ok, elements: [{ ...element(), ...bad }] }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
