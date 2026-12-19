import { randomUUID } from 'node:crypto';
import { desc } from 'drizzle-orm';
import type { ActivityEntry } from '@shared/types';
import { activityLogs } from '../db/schema';
import type { ServiceContext } from './context';

export function createActivityService(ctx: ServiceContext) {
  function log(
    kind: string,
    message: string,
    refs: { projectId?: string | null; conversationId?: string | null } = {},
  ): ActivityEntry {
    const entry: ActivityEntry = {
      id: randomUUID(),
      kind,
      message,
      projectId: refs.projectId ?? null,
      conversationId: refs.conversationId ?? null,
      createdAt: Date.now(),
    };
    ctx.db.insert(activityLogs).values(entry).run();
    ctx.emit('activity.added', entry);
    return entry;
  }

  function list(limit: number): ActivityEntry[] {
    return ctx.db.select().from(activityLogs).orderBy(desc(activityLogs.createdAt)).limit(limit).all();
  }

  return { log, list };
}
export type ActivityService = ReturnType<typeof createActivityService>;
