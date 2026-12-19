// Workflows: saving them. Running them is in workflow-runs.ts.
import { randomUUID } from 'node:crypto';
import { asc, count, desc, eq } from 'drizzle-orm';
import type { Workflow, WorkflowDoc, WorkflowLink, WorkflowRun, WorkflowStep, WorkflowSummary } from '@shared/types';
import { featureTemplate, hasCircle, MAX_STEPS } from '@shared/workflow';
import { workflowConnections, workflowDefinitions, workflowNodes, workflowRuns } from '../db/schema';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';

export function createWorkflowService(ctx: ServiceContext, activity: ActivityService) {
  const { db, sqlite } = ctx;
  const changed = (workflowId: string) => ctx.emit('workflows.changed', { workflowId, runId: null });

  function get(id: string): Workflow {
    const found = db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, id)).get();
    if (!found) throw new UserError('That workflow no longer exists.');
    return found;
  }

  function list(): WorkflowSummary[] {
    return db
      .select()
      .from(workflowDefinitions)
      .orderBy(desc(workflowDefinitions.updatedAt))
      .all()
      .map((w) => ({
        ...w,
        stepCount: db.select({ n: count() }).from(workflowNodes).where(eq(workflowNodes.workflowId, w.id)).get()!.n,
        lastRun: (db.select(runColumns).from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).orderBy(desc(workflowRuns.createdAt)).limit(1).get() as WorkflowRun | undefined) ?? null,
      }));
  }

  function create(name: string, projectId: string | null, template: 'empty' | 'feature'): Workflow {
    const id = randomUUID();
    const now = Date.now();
    db.insert(workflowDefinitions).values({ id, name, projectId, createdAt: now, updatedAt: now }).run();
    if (template === 'feature') {
      const { steps, links } = featureTemplate();
      save(id, steps, links);
    }
    activity.log('workflow.created', `New workflow “${name}”`, { projectId });
    changed(id);
    return get(id);
  }

  function update(id: string, patch: { name?: string; projectId?: string | null }): Workflow {
    get(id);
    db.update(workflowDefinitions).set({ ...patch, updatedAt: Date.now() }).where(eq(workflowDefinitions.id, id)).run();
    changed(id);
    return get(id);
  }

  /** Deletes the workflow and the record of its runs. The conversations its steps had are kept. */
  function remove(id: string): void {
    const { name } = get(id);
    db.delete(workflowDefinitions).where(eq(workflowDefinitions.id, id)).run();
    activity.log('workflow.removed', `Deleted the workflow “${name}”. Its conversations were kept.`);
    changed(id);
  }

  function open(id: string): WorkflowDoc {
    const workflow = get(id);
    const nodes = db.select().from(workflowNodes).where(eq(workflowNodes.workflowId, id)).orderBy(asc(workflowNodes.y)).all();
    const links = db.select().from(workflowConnections).where(eq(workflowConnections.workflowId, id)).all();
    return {
      workflow,
      steps: nodes.map((n) => ({ ...(JSON.parse(n.config) as Omit<WorkflowStep, 'id' | 'kind' | 'title' | 'x' | 'y'>), id: n.id, kind: n.kind, title: n.title, x: n.x, y: n.y })),
      links: links.map(({ id: linkId, source, target }) => ({ id: linkId, source, target })),
    };
  }

  /** Stores the whole workflow in one step, so it can never be half saved. Unfinished ones are fine; a circle is not. */
  function save(id: string, steps: WorkflowStep[], links: WorkflowLink[]): void {
    get(id);
    const ids = new Set(steps.map((s) => s.id));
    if (ids.size !== steps.length) throw new UserError('That workflow could not be saved: two steps have the same id.');
    if (steps.length > MAX_STEPS) throw new UserError(`A workflow can have ${MAX_STEPS} steps at most.`);
    const kept = links.filter((l, i) => ids.has(l.source) && ids.has(l.target) && links.findIndex((x) => x.source === l.source && x.target === l.target) === i);
    if (hasCircle(kept)) throw new UserError('That workflow could not be saved: its arrows go in a circle.');
    sqlite.transaction(() => {
      db.delete(workflowConnections).where(eq(workflowConnections.workflowId, id)).run();
      db.delete(workflowNodes).where(eq(workflowNodes.workflowId, id)).run();
      for (const { id: nodeId, kind, title, x, y, ...config } of steps) {
        db.insert(workflowNodes).values({ id: nodeId, workflowId: id, kind, title, x, y, config: JSON.stringify(config) }).run();
      }
      for (const l of kept) db.insert(workflowConnections).values({ ...l, workflowId: id }).run();
      db.update(workflowDefinitions).set({ updatedAt: Date.now() }).where(eq(workflowDefinitions.id, id)).run();
    })();
  }

  return { list, get, create, update, remove, open, save };
}
export type WorkflowService = ReturnType<typeof createWorkflowService>;

/** Everything about a run except its copy of the workflow, which is large. */
export const runColumns = {
  id: workflowRuns.id,
  workflowId: workflowRuns.workflowId,
  projectId: workflowRuns.projectId,
  input: workflowRuns.input,
  state: workflowRuns.state,
  error: workflowRuns.error,
  createdAt: workflowRuns.createdAt,
  finishedAt: workflowRuns.finishedAt,
};
