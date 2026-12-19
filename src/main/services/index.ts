// Builds every service and the IPC handler for each channel in the contract.
import type { IpcChannel, IpcOutputs, IpcParsed } from '@shared/ipc';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from '../browser';
import type { Updates } from '../updates';
import type { ProviderRegistry } from '../providers/registry';
import { accountsFolder, createAccountService } from './accounts';
import { createActivityService } from './activity';
import { createAgentOverview } from './agents';
import { createApprovalService } from './approvals';
import { createBridge } from './bridge';
import { UserError, type ServiceContext } from './context';
import { createCanvasService } from './canvases';
import { createContinuation } from './continuation';
import { createConversationService } from './conversations';
import { createCopyService } from './copies';
import { createProjectService, suggestedProjectName } from './projects';
import { createRunner } from './runner';
import { createRunningPrograms } from './running';
import { createSearchService } from './search';
import { createSettingsService } from './settings';
import { createTaskService, type TaskService } from './tasks';
import { createTerminalService } from './terminals';
import { createAttachmentService, safeName } from './attachments';
import { createUndoStore } from './undo';
import { createWorkbench } from './workbench';
import { createWorkflowRuns, type WorkflowRuns } from './workflow-runs';
import { createWorkflowService } from './workflows';

export interface AppEnvironment {
  appInfo(): IpcOutputs['app.info'];
  openDataFolder(): Promise<void>;
  openLicenses(): Promise<void>;
  backup(): Promise<{ at: number }>;
  updates: Updates;
  /** Applies settings that affect the window (theme). */
  applySettings(settings: IpcOutputs['settings.get']): void;
  browser: Browser;
}

export type Handlers = {
  [C in IpcChannel]: (input: IpcParsed<C>) => IpcOutputs[C] | Promise<IpcOutputs[C]>;
};

export function createServices(ctx: ServiceContext, options: { registry: ProviderRegistry; dataFolder: string }) {
  const activity = createActivityService(ctx);
  const settings = createSettingsService(ctx);
  const projects = createProjectService(ctx, activity);
  const conversations = createConversationService(ctx, activity);
  const search = createSearchService(ctx);
  const accounts = createAccountService(ctx, activity, options.registry, accountsFolder(options.dataFolder));
  const approvals = createApprovalService(ctx, (id) => conversations.get(id).title);
  const bridge = createBridge();
  const copies = createCopyService(ctx, { activity, conversations, projects, copiesRoot: join(options.dataFolder, 'copies') });
  const undo = createUndoStore(join(options.dataFolder, 'undo'));
  const attachments = createAttachmentService(ctx, join(options.dataFolder, 'attachments'));
  const running = createRunningPrograms(ctx);
  // Tasks and workflows start runs, and runs offer their tools: the runner reaches them only once all exist.
  let tasks: TaskService | null = null;
  let workflowRuns: WorkflowRuns | null = null;
  const runner = createRunner(ctx, {
    accounts,
    activity,
    conversations,
    projects,
    approvals,
    bridge,
    copies,
    undo,
    attachments,
    toolsFor: (id) => workflowRuns?.toolsFor(id) ?? tasks?.toolsFor(id) ?? [],
    keepRunning: (id, programs) => running.add(id, conversations.get(id).title, programs),
    scratchRoot: join(options.dataFolder, 'scratch'),
  });
  tasks = createTaskService(ctx, { activity, approvals, conversations, copies, runner });
  const workflows = createWorkflowService(ctx, activity);
  workflowRuns = createWorkflowRuns(ctx, { accounts, activity, conversations, projects, runner, settings, workflows });
  const continuation = createContinuation(ctx, { accounts, activity, conversations, runner });
  const workbench = createWorkbench(ctx, { activity, conversations, copies, projects });
  const terminals = createTerminalService(ctx, workbench.folderOf);
  return { activity, attachments, settings, projects, conversations, search, accounts, runner, running, continuation, approvals, bridge, copies, undo, tasks, workflows, workflowRuns, workbench, terminals, canvases: createCanvasService(ctx, activity), agents: createAgentOverview({ accounts, approvals, conversations, runner, tasks }) };
}
export type Services = ReturnType<typeof createServices>;

export function createHandlers(services: Services, ctx: ServiceContext, env: AppEnvironment): Handlers {
  const { activity, attachments, settings, projects, conversations, search, accounts, runner, running, continuation, approvals, copies, tasks, agents, canvases, workbench, terminals, workflows, workflowRuns } = services;
  const { browser } = env;
  /** The last file a conversation was exported to, the only one the page may ask to show. */
  let lastExport: string | null = null;
  const requireIdle = (id: string) => {
    if (runner.isActive(id)) throw new UserError('Wait for this conversation to finish, or stop it first.');
  };
  return {
    'app.info': () => env.appInfo(),
    'app.openDataFolder': () => env.openDataFolder(),
    'app.openLicenses': () => env.openLicenses(),
    'app.backup': () => env.backup(),
    'app.copyText': ({ text }) => ctx.platform.copyText(text),
    'programs.list': () => running.check(),
    'programs.stop': ({ id }) => running.stop(id),
    'programs.stopAll': () => running.stopAll(),
    'updates.state': () => env.updates.state(),
    'updates.check': async () => {
      await env.updates.check();
      return env.updates.state();
    },
    'updates.download': () => env.updates.download(),
    'updates.install': () => env.updates.install(),

    'settings.get': () => settings.get(),
    'settings.update': (patch) => {
      const next = settings.update(patch);
      env.applySettings(next);
      return next;
    },

    'activity.list': ({ limit }) => activity.list(limit),

    'projects.list': () => projects.list(),
    'projects.pickFolder': async () => {
      const path = await ctx.platform.pickFolder();
      return path ? { path, suggestedName: suggestedProjectName(path) } : null;
    },
    'projects.linkFolder': async ({ path: dropped }) => {
      const path = dropped ?? (await ctx.platform.pickFolder());
      if (!path) return null;
      const found = projects.findByFolder(path);
      return found ? { project: found, isNew: false } : { project: await projects.create(suggestedProjectName(path), path), isNew: true };
    },
    'projects.create': ({ name, rootPath }) => projects.create(name, rootPath),
    'projects.update': ({ id, ...patch }) => projects.update(id, patch),
    'projects.remove': ({ id }) => {
      if (runner.isProjectBusy(id)) throw new UserError('A conversation in this project is still working. Stop it first.');
      if (workflowRuns.isBusy({ projectId: id })) throw new UserError('A workflow is running in this project. Stop it first.');
      projects.remove(id);
    },
    'projects.touch': ({ id }) => projects.touch(id),
    'projects.openFolder': ({ id, path }) => projects.openFolder(id, path),
    'projects.addFolder': async ({ id }) => {
      const path = await ctx.platform.pickFolder();
      return path ? projects.addFolder(id, path) : null;
    },
    'projects.removeFolder': ({ id, path }) => projects.removeFolder(id, path),
    'projects.openInEditor': ({ id, relPath }) => projects.openInEditor(id, settings.get().editor, relPath),
    'projects.gitStatus': ({ id }) => projects.gitStatus(id),
    'projects.listFiles': ({ id, relPath }) => projects.listFiles(id, relPath),

    'conversations.list': ({ scope }) => conversations.list(scope),
    'conversations.get': ({ id }) => {
      const c = conversations.get(id);
      runner.prepare(c);
      return c;
    },
    'conversations.create': ({ projectId, title, providerId }) =>
      conversations.create({ projectId, title, permissionMode: settings.get().defaultPermissionMode, providerId: providerId ?? accounts.defaultProvider(settings.get().defaultProvider) }),
    'conversations.rename': ({ id, title }) => conversations.rename(id, title),
    'conversations.setPinned': ({ id, pinned }) => conversations.setPinned(id, pinned),
    'conversations.setPermissionMode': ({ id, permissionMode }) => {
      approvals.forget(id);
      return conversations.setPermissionMode(id, permissionMode);
    },
    'conversations.move': ({ id, projectId }) => conversations.move(id, projectId),
    'conversations.trash': ({ id }) => conversations.trash(id),
    'conversations.restore': ({ id }) => conversations.restore(id),
    'conversations.purge': async ({ id }) => {
      conversations.purge(id);
      await copies.cleanOrphans();
      await attachments.cleanOrphans(conversations.exists);
    },
    'conversations.messages': ({ id }) => runner.messages(id),
    'conversations.send': ({ id, content, attachments: files }) => runner.send(id, content, { attachments: files }),
    'conversations.useFolder': async ({ id, path: dropped }) => {
      requireIdle(id);
      const path = dropped ?? (await ctx.platform.pickFolder());
      if (!path) return null;
      const project = projects.findByFolder(path) ?? (await projects.create(suggestedProjectName(path), path));
      return conversations.move(id, project.id);
    },
    'conversations.addFolder': async ({ id, path: dropped }) => {
      const c = conversations.get(id);
      if (!c.projectId) throw new UserError('Choose the folder this conversation works in first.');
      const path = dropped ?? (await ctx.platform.pickFolder());
      if (!path) return null;
      const project = projects.get(c.projectId);
      return conversations.addFolder(id, path, [project.rootPath, ...project.folders, ...(c.copyBranch ? [runner.workingFolder(c)] : [])]);
    },
    'conversations.removeFolder': ({ id, path }) => conversations.removeFolder(id, path),
    'conversations.export': async ({ id, format, content }) => {
      const c = conversations.get(id);
      const file = await ctx.platform.pickSavePath(`${safeName(c.title).replace(/\.[^.]*$/, '') || 'Conversation'}.${format === 'pdf' ? 'pdf' : 'md'}`, format);
      if (!file) return null;
      if (format === 'pdf') await ctx.platform.printToPdf(content, file);
      else await writeFile(file, content, 'utf8');
      activity.log('conversation.exported', `Saved “${c.title}” as ${file}`, { projectId: c.projectId, conversationId: id });
      lastExport = file;
      return file;
    },
    'conversations.showExport': () => {
      if (lastExport) ctx.platform.showInFolder(lastExport);
    },
    'attachments.pick': ({ id }) => attachments.pick(conversations.get(id).id),
    'attachments.add': ({ id, name, data }) => attachments.add(conversations.get(id).id, name, data),
    'attachments.preview': ({ id, attachmentId }) => attachments.preview(id, attachmentId),
    'attachments.open': ({ id, attachmentId }) => attachments.open(id, attachmentId),
    'attachments.remove': ({ id, attachmentId }) => {
      if (conversations.listMessages(id).some((m) => m.meta.attachments?.some((a) => a.id === attachmentId))) throw new UserError('That file was already sent.');
      return attachments.remove(id, attachmentId);
    },
    'conversations.tail': ({ id, count }) => runner.messages(id).slice(-count),
    'conversations.stop': ({ id }) => runner.stop(id),
    'conversations.setAccount': ({ id, providerId, accountId }) => runner.setAccount(id, accountId, { providerId }),
    'conversations.setModel': ({ id, model }) => runner.setModel(id, model),
    'conversations.setEffort': ({ id, effort }) => conversations.patch(id, { effort }, false),
    'conversations.context': ({ id }) => runner.context(id),
    'conversations.compact': ({ id }) => runner.compact(id),

    'conversations.resumeAtReset': ({ id }) => continuation.waitForReset(id),
    'conversations.cancelResume': ({ id }) => continuation.cancelWait(id),

    'conversations.createCopy': ({ id }) => {
      requireIdle(id);
      return copies.create(id);
    },
    'conversations.copyStatus': ({ id }) => copies.status(id),
    'conversations.bringInCopy': async ({ id }) => {
      requireIdle(id);
      const c = conversations.get(id);
      // A task's changes go back to the agent that asked, if that one works in a copy too. Otherwise into the project.
      const parentId = tasks.parentOf(id);
      const parent = parentId && conversations.exists(parentId) ? conversations.get(parentId) : null;
      const target = parent?.copyBranch ? copies.folderOf(parent) : c.projectId ? projects.get(c.projectId).rootPath : null;
      if (!target) throw new UserError("This conversation isn't in a project any more. Move it to one first.");
      runner.requireFree(target, id);
      const files = await copies.bringIn(id, target);
      const where = parent?.copyBranch ? `the copy of “${parent.title}”` : 'the project folder';
      conversations.addMessage(id, {
        role: 'notice',
        content: `Brought ${files} changed ${files === 1 ? 'file' : 'files'} into ${where}.`,
        meta: { tell: `The user brought your changes into ${where}.` },
      });
      return { files };
    },
    'conversations.discardCopy': ({ id }) => {
      requireIdle(id);
      return copies.discard(id);
    },
    'conversations.toggleUndo': ({ messageId }) => runner.toggleUndo(messageId),

    'files.list': ({ target, relPath }) => workbench.list(target, relPath),
    'files.read': ({ target, relPath }) => workbench.read(target, relPath),
    'files.edit': ({ target, relPath }) => workbench.openInEditor(target, relPath, settings.get().editor),
    'files.reveal': ({ target, relPath }) => workbench.reveal(target, relPath),
    'files.fullPath': ({ target, relPath }) => workbench.fullPath(target, relPath),
    'files.find': ({ target, query }) => workbench.findFiles(target, query),
    'files.search': ({ target, query }) => workbench.searchText(target, query),
    'git.changes': ({ target }) => workbench.changes(target),
    'git.diff': ({ target, path, staged }) => workbench.diff(target, path, staged),
    'git.stage': ({ target, paths }) => workbench.stage(target, paths),
    'git.unstage': ({ target, paths }) => workbench.unstage(target, paths),
    'git.commit': ({ target, message }) => workbench.commit(target, message),

    'terminals.list': () => terminals.list(),
    'terminals.shells': () => terminals.shells(),
    'terminals.create': ({ target, shell, cols, rows }) => terminals.create(target, shell, { cols, rows }),
    'terminals.attach': ({ id }) => terminals.attach(id),
    'terminals.write': ({ id, data }) => terminals.write(id, data),
    'terminals.drawn': ({ id, count }) => terminals.drawn(id, count),
    'terminals.resize': ({ id, cols, rows }) => terminals.resize(id, cols, rows),
    'terminals.isBusy': ({ id }) => terminals.isBusy(id),
    'terminals.close': ({ id }) => terminals.close(id),

    'browser.state': () => browser.state(),
    'browser.open': ({ address }) => browser.open(address),
    'browser.go': ({ id, address }) => browser.go(id, address),
    'browser.select': ({ id }) => browser.select(id),
    'browser.close': ({ id }) => browser.close(id),
    'browser.act': ({ id, action }) => (action === 'external' ? ctx.platform.openExternal(browser.urlOf(id)) : browser.act(id, action)),
    'browser.place': ({ spot }) => browser.setSpot(spot),

    'workflows.list': () => workflows.list(),
    'workflows.create': ({ name, projectId, template }) => workflows.create(name, projectId, template),
    'workflows.update': ({ id, ...patch }) => workflows.update(id, patch),
    'workflows.remove': ({ id }) => {
      if (workflowRuns.isBusy({ workflowId: id })) throw new UserError('This workflow is running. Stop it first.');
      workflows.remove(id);
    },
    'workflows.open': ({ id }) => workflows.open(id),
    'workflows.save': ({ id, steps, links }) => workflows.save(id, steps, links),
    'workflows.start': ({ id, input }) => workflowRuns.start(id, input),
    'workflows.runs': ({ id }) => workflowRuns.list(id),
    'workflows.run': ({ runId }) => workflowRuns.open(runId),
    'workflows.stop': ({ runId }) => workflowRuns.stop(runId),
    'workflows.resume': ({ runId }) => workflowRuns.resume(runId),
    'workflows.questions': () => workflowRuns.questions(),
    'workflows.answer': ({ runId, stepId, decision, note }) => workflowRuns.answer(runId, stepId, decision, note),

    'canvases.list': () => canvases.list(),
    'canvases.create': ({ name, projectId }) => canvases.create(name, projectId),
    'canvases.rename': ({ id, name }) => canvases.rename(id, name),
    'canvases.remove': ({ id }) => canvases.remove(id),
    'canvases.open': ({ id }) => canvases.open(id),
    'canvases.save': ({ id, elements, edges }) => canvases.save(id, elements, edges),
    'canvases.saveViewport': ({ id, ...viewport }) => canvases.saveViewport(id, viewport),

    'agents.list': () => agents.list(),
    'tasks.list': () => tasks.list(),
    'approvals.list': () => approvals.list(),
    'approvals.answer': ({ id, decision, note }) => approvals.answer(id, decision, note),

    'providers.list': () => accounts.providers(),
    'providers.refresh': () => accounts.refresh(true),
    'accounts.add': ({ providerId, label }) => accounts.add(providerId, label),
    'accounts.rename': ({ id, label }) => accounts.rename(id, label),
    'accounts.setDefault': ({ id }) => accounts.setDefault(id),
    'accounts.setAutoSwitch': ({ id, enabled }) => accounts.setAutoSwitch(id, enabled),
    'accounts.remove': ({ id }) => {
      if (runner.isAccountBusy(id)) throw new UserError('A conversation is using this account right now. Stop it first.');
      return accounts.remove(id);
    },
    'accounts.signIn': ({ id, method }) => {
      if (runner.isAccountBusy(id)) throw new UserError('A conversation is using this account right now. Stop it first.');
      return method === 'terminal' ? accounts.signInWithTerminal(id) : accounts.signIn(id);
    },
    'accounts.reopenSignInPage': ({ id }) => accounts.reopenSignInPage(id),
    'accounts.cancelSignIn': ({ id }) => accounts.cancelSignIn(id),
    'accounts.signOut': ({ id }) => {
      if (runner.isAccountBusy(id)) throw new UserError('A conversation is using this account right now. Stop it first.');
      return accounts.signOut(id);
    },

    'search.query': ({ text, limit }) => search.query(text, limit),
  };
}
