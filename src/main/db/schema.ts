// Database schema. After changing this file, run `npm run db:generate` to create a migration.
// Times are Unix milliseconds. IDs are random UUIDs.
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { EFFORTS } from '../../shared/types'; // not through the alias: drizzle-kit doesn't know it

const now = sql`(unixepoch('subsec') * 1000)`;

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(), // JSON
  updatedAt: integer('updated_at').notNull().default(now),
});

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  rootPath: text('root_path').notNull().unique(),
  instructions: text('instructions').notNull().default(''),
  folders: text('folders', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
  lastOpenedAt: integer('last_opened_at'),
});

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    providerId: text('provider_id').notNull().default('claude-code'),
    accountId: text('account_id'),
    model: text('model'),
    effort: text('effort', { enum: EFFORTS }),
    permissionMode: text('permission_mode', { enum: ['read-only', 'ask-first', 'edit-files', 'auto'] })
      .notNull()
      .default('read-only'),
    status: text('status', { enum: ['idle', 'working', 'failed', 'stopped'] })
      .notNull()
      .default('idle'),
    providerSessionId: text('provider_session_id'),
    // A provider session can only be resumed by the account and in the folder it was started with.
    sessionAccountId: text('session_account_id'),
    sessionCwd: text('session_cwd'),
    contextUsed: integer('context_used'),
    contextSize: integer('context_size'),
    resumeAt: integer('resume_at'),
    // Set while the conversation works in its own copy (git worktree). copy_base: snapshot of what is already in the project.
    copyBranch: text('copy_branch'),
    copyPrefix: text('copy_prefix'),
    copyBase: text('copy_base'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    // Folders the user added to this conversation only. Inside its working folder they point the agent there.
    folders: text('folders', { mode: 'json' }).$type<string[]>().notNull().default([]),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    index('conversations_project_idx').on(t.projectId, t.updatedAt),
    index('conversations_deleted_idx').on(t.deletedAt),
  ],
);

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant', 'notice'] }).notNull(),
    content: text('content').notNull(),
    status: text('status', { enum: ['complete', 'streaming', 'stopped', 'failed'] })
      .notNull()
      .default('complete'),
    providerId: text('provider_id'),
    accountId: text('account_id'),
    model: text('model'),
    meta: text('meta').notNull().default('{}'), // JSON
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

export const activityLogs = sqliteTable(
  'activity_logs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    message: text('message').notNull(),
    projectId: text('project_id'),
    conversationId: text('conversation_id'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('activity_created_idx').on(t.createdAt)],
);

export const providerAccounts = sqliteTable(
  'provider_accounts',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id').notNull(),
    label: text('label').notNull(),
    // system: the sign-in the user's own terminal uses. profile: a separate config folder made by Smurfy.
    kind: text('kind', { enum: ['system', 'profile'] }).notNull(),
    // Folder name under <data folder>/accounts/<provider>. Never a credential: the provider's own tool keeps those.
    profileDir: text('profile_dir'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    autoSwitch: integer('auto_switch', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['unknown', 'connected', 'signed-out', 'error'] })
      .notNull()
      .default('unknown'),
    statusDetail: text('status_detail'),
    identity: text('identity'), // email address shown to tell accounts apart
    plan: text('plan'),
    signInEndsAt: integer('sign_in_ends_at'),
    limitedUntil: integer('limited_until'),
    usage: text('usage').notNull().default('[]'), // JSON: UsageWindow[]
    usageAt: integer('usage_at'),
    lastCheckedAt: integer('last_checked_at'),
    lastUsedAt: integer('last_used_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('provider_accounts_provider_idx').on(t.providerId)],
);

// What happened to a conversation besides messages: account changes, errors, limits.
export const conversationEvents = sqliteTable(
  'conversation_events',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    data: text('data').notNull().default('{}'), // JSON
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('conversation_events_idx').on(t.conversationId, t.createdAt)],
);

// Work one agent gave to another. Each task is also an ordinary conversation.
export const agentTasks = sqliteTable(
  'agent_tasks',
  {
    id: text('id').primaryKey(),
    fromConversationId: text('from_conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    toConversationId: text('to_conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    instructions: text('instructions').notNull(),
    state: text('state', { enum: ['working', 'waiting', 'stopped', 'done', 'failed'] }).notNull(),
    result: text('result'),
    createdAt: integer('created_at').notNull().default(now),
    finishedAt: integer('finished_at'),
    deliveredAt: integer('delivered_at'),
  },
  (t) => [index('agent_tasks_from_idx').on(t.fromConversationId), index('agent_tasks_to_idx').on(t.toConversationId)],
);

export const canvases = sqliteTable('canvases', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** New conversations on this canvas start in this project. */
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  viewX: real('view_x').notNull().default(0),
  viewY: real('view_y').notNull().default(0),
  viewZoom: real('view_zoom').notNull().default(1),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
});

export const canvasElements = sqliteTable(
  'canvas_elements',
  {
    id: text('id').primaryKey(),
    canvasId: text('canvas_id')
      .notNull()
      .references(() => canvases.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['conversation', 'project', 'note', 'group'] }).notNull(),
    /** The conversation or project this card shows. No foreign key: a card may outlive what it shows, and then says so. */
    refId: text('ref_id'),
    /** The text of a note, or the name of a group. */
    content: text('content').notNull().default(''),
    color: text('color', { enum: ['amber', 'green', 'blue', 'rose', 'violet'] }),
    // Inside a group, x and y are measured from the group's corner.
    x: real('x').notNull(),
    y: real('y').notNull(),
    w: real('w').notNull(),
    h: real('h').notNull(),
    z: integer('z').notNull().default(0),
    parentId: text('parent_id'),
  },
  (t) => [index('canvas_elements_canvas_idx').on(t.canvasId)],
);

export const canvasEdges = sqliteTable(
  'canvas_edges',
  {
    id: text('id').primaryKey(),
    canvasId: text('canvas_id')
      .notNull()
      .references(() => canvases.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    target: text('target').notNull(),
    sourceSide: text('source_side', { enum: ['top', 'right', 'bottom', 'left'] }),
    targetSide: text('target_side', { enum: ['top', 'right', 'bottom', 'left'] }),
    label: text('label').notNull().default(''),
  },
  (t) => [index('canvas_edges_canvas_idx').on(t.canvasId)],
);

export const workflowDefinitions = sqliteTable('workflow_definitions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
});

const ofWorkflow = () =>
  text('workflow_id')
    .notNull()
    .references(() => workflowDefinitions.id, { onDelete: 'cascade' });

export const workflowNodes = sqliteTable(
  'workflow_nodes',
  {
    id: text('id').notNull(),
    workflowId: ofWorkflow(),
    kind: text('kind', { enum: ['agent', 'command', 'approval'] }).notNull(),
    title: text('title').notNull(),
    x: real('x').notNull(),
    y: real('y').notNull(),
    config: text('config').notNull(), // JSON: the rest of WorkflowStep
  },
  (t) => [primaryKey({ columns: [t.workflowId, t.id] })],
);

export const workflowConnections = sqliteTable(
  'workflow_connections',
  {
    id: text('id').notNull(),
    workflowId: ofWorkflow(),
    source: text('source').notNull(),
    target: text('target').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workflowId, t.id] })],
);

export const workflowRuns = sqliteTable(
  'workflow_runs',
  {
    id: text('id').primaryKey(),
    workflowId: ofWorkflow(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** What the user wants, in their words. */
    input: text('input').notNull(),
    /** The steps and arrows as they were at the start. JSON. */
    definition: text('definition').notNull(),
    state: text('state', { enum: ['running', 'done', 'failed', 'stopped'] }).notNull(),
    error: text('error'),
    starts: integer('starts').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    finishedAt: integer('finished_at'),
  },
  (t) => [index('workflow_runs_idx').on(t.workflowId, t.createdAt)],
);

export const workflowRunSteps = sqliteTable(
  'workflow_run_steps',
  {
    runId: text('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    stepId: text('step_id').notNull(),
    // asking: may it start? review: is the result good? limit: the plan limit. ignored: failed, but the run went on. returning: sends work back.
    state: text('state', { enum: ['pending', 'asking', 'running', 'limit', 'review', 'done', 'ignored', 'failed', 'returning', 'stopped'] }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    sentBack: integer('sent_back').notNull().default(0),
    conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    output: text('output'),
    /** Why it waits, failed or stopped. */
    note: text('note'),
    /** What the agent is told when the step runs again. */
    feedback: text('feedback'),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
  },
  (t) => [primaryKey({ columns: [t.runId, t.stepId] }), index('workflow_run_steps_conversation_idx').on(t.conversationId)],
);
