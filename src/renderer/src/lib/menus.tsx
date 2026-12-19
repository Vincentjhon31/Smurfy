// What can be done with a project, conversation or canvas, wherever one is shown: in its menu button and on right-click.
import {
  ArchiveRestore,
  Code2,
  Columns2,
  Copy,
  FileDiff,
  FileDown,
  FolderGit2,
  FolderInput,
  FolderOpen,
  FolderTree,
  LayoutDashboard,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Pin,
  PinOff,
  SquareTerminal,
  Trash2,
  Unlink,
} from 'lucide-react';
import type { Canvas, Conversation, Project } from '@shared/types';
import type { MenuEntry } from '@/components/ui';
import { conversationActions } from '@/pages/useConversationActions';
import { attempt, useApp, type Route } from '@/stores/app';
import { forgetCanvas } from '@/stores/canvas';
import { call } from './api';
import { exportConversation } from './exportConversation';
import { plural } from './format';

export const editorNames = { vscode: 'VS Code', cursor: 'Cursor', system: 'default app' } as const;

const ICON = 14;

export async function copyText(text: string, done = 'Copied'): Promise<void> {
  const { toast } = useApp.getState();
  try {
    await call('app.copyText', { text });
    toast(done);
  } catch (error) {
    toast((error as Error).message, { tone: 'error' });
  }
}

export async function startConversation(projectId: string | null): Promise<void> {
  const { refresh, navigate } = useApp.getState();
  const c = await attempt(() => call('conversations.create', { projectId }));
  if (!c) return;
  await refresh();
  navigate({ name: 'conversation', id: c.id });
}

// ---- Projects -------------------------------------------------------------------------------------------------

/** Folders dropped from File Explorer become projects; ones already linked are found again. */
export async function linkFolders(paths: string[]): Promise<Project[]> {
  const { refresh, toast } = useApp.getState();
  const linked: { project: Project; isNew: boolean }[] = [];
  for (const path of paths) {
    const result = await attempt(() => call('projects.linkFolder', { path }));
    if (result) linked.push(result);
  }
  if (linked.some((l) => l.isNew)) await refresh();
  const fresh = linked.filter((l) => l.isNew).map((l) => `“${l.project.name}”`);
  if (fresh.length > 0) toast(`Linked ${fresh.join(', ')}`);
  return linked.map((l) => l.project);
}

export async function renameProject(p: Project): Promise<void> {
  const { prompt, refresh } = useApp.getState();
  const name = await prompt({ title: 'Rename project', label: 'Name', initial: p.name, confirmLabel: 'Rename' });
  if (name && name !== p.name && (await attempt(() => call('projects.update', { id: p.id, name })))) await refresh();
}

export async function removeProject(p: Project): Promise<void> {
  const { confirm, refresh, toast } = useApp.getState();
  const ok = await confirm({
    title: `Remove “${p.name}” from Smurfy?`,
    body: `The folder ${p.rootPath} is not touched. Its ${plural(p.conversationCount, 'conversation')} stay in Smurfy, under Not in a project.`,
    confirmLabel: 'Remove project',
    danger: true,
  });
  if (!ok) return;
  const done = await attempt(async () => {
    await call('projects.remove', { id: p.id });
    return true;
  });
  if (!done) return;
  await refresh();
  leaveIfShown((r) => r?.name === 'project' && r.id === p.id);
  toast(`Removed “${p.name}”`);
}

export function projectMenu(p: Project): MenuEntry[] {
  const { navigate, openSide, settings } = useApp.getState();
  const to: Route = { name: 'project', id: p.id };
  const missing = !p.folderExists;
  const show = (panel: 'files' | 'changes' | 'terminal') => {
    navigate(to);
    useApp.getState().showInDock(panel);
  };
  return [
    { label: 'Open', icon: <FolderGit2 size={ICON} />, onSelect: () => navigate(to) },
    { label: 'Open to the side', icon: <Columns2 size={ICON} />, onSelect: () => openSide(to) },
    { label: 'New conversation here', icon: <MessageSquarePlus size={ICON} />, onSelect: () => void startConversation(p.id) },
    'separator',
    { label: 'Files', icon: <FolderTree size={ICON} />, disabled: missing, onSelect: () => show('files') },
    { label: 'Changes', icon: <FileDiff size={ICON} />, disabled: missing, onSelect: () => show('changes') },
    { label: 'Terminal', icon: <SquareTerminal size={ICON} />, disabled: missing, onSelect: () => show('terminal') },
    'separator',
    { label: 'Show in File Explorer', icon: <FolderOpen size={ICON} />, disabled: missing, onSelect: () => void attempt(() => call('projects.openFolder', { id: p.id })) },
    { label: `Open in ${editorNames[settings?.editor ?? 'vscode']}`, icon: <Code2 size={ICON} />, disabled: missing, onSelect: () => void attempt(() => call('projects.openInEditor', { id: p.id })) },
    { label: 'Copy path', icon: <Copy size={ICON} />, onSelect: () => void copyText(p.rootPath, 'Path copied') },
    'separator',
    { label: 'Rename…', icon: <Pencil size={ICON} />, onSelect: () => void renameProject(p) },
    { label: 'Remove from Smurfy…', icon: <Unlink size={ICON} />, danger: true, onSelect: () => void removeProject(p) },
  ];
}

// ---- Conversations --------------------------------------------------------------------------------------------

export function conversationMenu(c: Conversation): MenuEntry[] {
  const actions = conversationActions();
  const { navigate, openSide, refresh } = useApp.getState();
  if (c.deletedAt !== null) {
    return [
      { label: 'Restore', icon: <ArchiveRestore size={ICON} />, onSelect: () => void actions.restore(c) },
      'separator',
      { label: 'Delete permanently…', icon: <Trash2 size={ICON} />, danger: true, onSelect: () => void actions.purge(c) },
    ];
  }
  const to: Route = { name: 'conversation', id: c.id };
  return [
    { label: 'Open', icon: <MessageSquare size={ICON} />, onSelect: () => navigate(to) },
    { label: 'Open to the side', icon: <Columns2 size={ICON} />, onSelect: () => openSide(to) },
    'separator',
    { label: 'Rename…', icon: <Pencil size={ICON} />, onSelect: () => void actions.rename(c) },
    {
      label: c.pinned ? 'Unpin' : 'Pin to top',
      icon: c.pinned ? <PinOff size={ICON} /> : <Pin size={ICON} />,
      onSelect: () => void attempt(() => call('conversations.setPinned', { id: c.id, pinned: !c.pinned })).then(refresh),
    },
    { label: 'Move to project…', icon: <FolderInput size={ICON} />, onSelect: () => void actions.move(c) },
    'separator',
    { label: 'Save as Markdown…', icon: <FileDown size={ICON} />, onSelect: () => void exportConversation(c.id, 'markdown') },
    { label: 'Save as PDF…', icon: <FileDown size={ICON} />, onSelect: () => void exportConversation(c.id, 'pdf') },
    'separator',
    { label: 'Delete', icon: <Trash2 size={ICON} />, danger: true, onSelect: () => void actions.trash(c) },
  ];
}

// ---- Canvases -------------------------------------------------------------------------------------------------

export async function renameCanvas(c: Canvas): Promise<void> {
  const { prompt, refresh } = useApp.getState();
  const name = await prompt({ title: 'Rename canvas', label: 'Name', initial: c.name, confirmLabel: 'Rename' });
  if (name && (await attempt(() => call('canvases.rename', { id: c.id, name })))) await refresh();
}

export async function removeCanvas(c: Canvas): Promise<void> {
  const { confirm, refresh } = useApp.getState();
  const ok = await confirm({
    title: `Delete “${c.name}”?`,
    body: "Its notes, groups and arrows are deleted for good. The conversations and projects on it are kept. This can't be undone.",
    confirmLabel: 'Delete canvas',
    danger: true,
  });
  if (!ok) return;
  const done = await attempt(async () => {
    await call('canvases.remove', { id: c.id });
    return true;
  });
  if (!done) return;
  forgetCanvas(c.id);
  leaveIfShown((r) => (r?.name === 'canvas' && r.id === c.id) || (r?.name === 'focus' && r.canvasId === c.id));
  await refresh();
}

export function canvasMenu(c: Canvas): MenuEntry[] {
  const { navigate, openSide } = useApp.getState();
  const to: Route = { name: 'canvas', id: c.id };
  return [
    { label: 'Open', icon: <LayoutDashboard size={ICON} />, onSelect: () => navigate(to) },
    { label: 'Open to the side', icon: <Columns2 size={ICON} />, onSelect: () => openSide(to) },
    'separator',
    { label: 'Rename…', icon: <Pencil size={ICON} />, onSelect: () => void renameCanvas(c) },
    { label: 'Delete…', icon: <Trash2 size={ICON} />, danger: true, onSelect: () => void removeCanvas(c) },
  ];
}

/** Closes the half that shows something that is gone, or goes home if it was the only one. */
function leaveIfShown(shows: (r: Route | null) => boolean): void {
  const state = useApp.getState();
  if (shows(state.other)) state.closeHalf(!state.onRight);
  if (shows(useApp.getState().route)) useApp.getState().navigate({ name: 'home' });
}
