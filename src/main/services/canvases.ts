// Canvases: where things sit and how they connect. A canvas only shows conversations and projects; it never owns them.
// Notes and groups exist only on their canvas.
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, notInArray } from 'drizzle-orm';
import type { Canvas, CanvasDoc, CanvasEdge, CanvasElement } from '@shared/types';
import { canvasEdges, canvasElements, canvases } from '../db/schema';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';

export function createCanvasService(ctx: ServiceContext, activity: ActivityService) {
  const { db, sqlite } = ctx;

  const list = (): Canvas[] => db.select().from(canvases).orderBy(desc(canvases.updatedAt)).all();

  function get(id: string): Canvas {
    const found = db.select().from(canvases).where(eq(canvases.id, id)).get();
    if (!found) throw new UserError('That canvas no longer exists.');
    return found;
  }

  function create(name: string, projectId: string | null): Canvas {
    const id = randomUUID();
    const now = Date.now();
    db.insert(canvases).values({ id, name, projectId, createdAt: now, updatedAt: now }).run();
    activity.log('canvas.created', `New canvas “${name}”`, { projectId });
    return get(id);
  }

  function rename(id: string, name: string): Canvas {
    get(id);
    db.update(canvases).set({ name }).where(eq(canvases.id, id)).run();
    return get(id);
  }

  /** Deletes the canvas with its notes. Conversations and projects that were on it are not touched. */
  function remove(id: string): void {
    const { name } = get(id);
    db.delete(canvases).where(eq(canvases.id, id)).run();
    activity.log('canvas.removed', `Deleted the canvas “${name}”. Its conversations were kept.`);
  }

  function open(id: string): CanvasDoc {
    const canvas = get(id);
    const elements = db.select().from(canvasElements).where(eq(canvasElements.canvasId, id)).orderBy(asc(canvasElements.z)).all();
    const edges = db.select().from(canvasEdges).where(eq(canvasEdges.canvasId, id)).all();
    return {
      canvas,
      elements: elements.map(({ canvasId: _c, ...e }): CanvasElement => e),
      edges: edges.map(({ canvasId: _c, ...e }): CanvasEdge => e),
    };
  }

  /** Stores the whole canvas in one step, so it can never be half saved. */
  function save(id: string, elements: CanvasElement[], edges: CanvasEdge[]): void {
    get(id);
    const ids = new Set(elements.map((e) => e.id));
    if (ids.size !== elements.length) throw new UserError('That canvas could not be saved: two cards have the same id.');
    // A card in a group that is gone, or an arrow to a card that is gone, would never be seen again.
    const parents = new Set(elements.filter((e) => e.kind === 'group').map((e) => e.id));
    const kept = edges.filter((e) => ids.has(e.source) && ids.has(e.target));

    sqlite.transaction(() => {
      db.delete(canvasEdges).where(eq(canvasEdges.canvasId, id)).run();
      const mine = eq(canvasElements.canvasId, id);
      db.delete(canvasElements)
        .where(ids.size > 0 ? and(mine, notInArray(canvasElements.id, [...ids])) : mine)
        .run();
      // An id that already belongs to another canvas must not be moved by a save of this one.
      const taken = ids.size > 0 ? db.select({ id: canvasElements.id, c: canvasElements.canvasId }).from(canvasElements).where(inArray(canvasElements.id, [...ids])).all() : [];
      if (taken.some((t) => t.c !== id)) throw new UserError('That canvas could not be saved: a card belongs to another canvas.');
      elements.forEach((e, z) => {
        const values = { ...e, canvasId: id, z, parentId: e.parentId && parents.has(e.parentId) && e.parentId !== e.id ? e.parentId : null };
        db.insert(canvasElements).values(values).onConflictDoUpdate({ target: canvasElements.id, set: values }).run();
      });
      for (const e of kept) db.insert(canvasEdges).values({ ...e, canvasId: id }).run();
      db.update(canvases).set({ updatedAt: Date.now() }).where(eq(canvases.id, id)).run();
    })();
  }

  function saveViewport(id: string, viewport: { x: number; y: number; zoom: number }): void {
    db.update(canvases).set({ viewX: viewport.x, viewY: viewport.y, viewZoom: viewport.zoom }).where(eq(canvases.id, id)).run();
  }

  return { list, get, create, rename, remove, open, save, saveViewport };
}
export type CanvasService = ReturnType<typeof createCanvasService>;
