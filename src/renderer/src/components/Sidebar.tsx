import { Bot, CircleHelp, FolderGit2, FolderPlus, History, Home, Inbox, LayoutDashboard, MessagesSquare, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, Settings, Trash2, Users, Workflow } from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { useAi } from '@/stores/ai';
import { attempt, useApp, type Route } from '@/stores/app';
import { call, droppedFolders } from '@/lib/api';
import { canvasMenu, conversationMenu, linkFolders, projectMenu, startConversation } from '@/lib/menus';
import { Logo } from './Logo';
import { showContextMenu } from './ContextMenu';
import { useWorkflows } from '@/stores/workflows';
import { DRAG_TYPE } from '@/lib/canvasModel';
import { IconButton, Lamp, lampFor, Menu, type MenuEntry } from './ui';

function same(a: Route, b: Route) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const useCollapsed = () => useApp((s) => s.settings?.sidebarCollapsed ?? false);

function NavItem({
  to,
  icon,
  label,
  count,
  asking,
  drag,
  menu,
}: {
  to: Route;
  icon: ReactNode;
  label: string;
  count?: number;
  asking?: number;
  drag?: { kind: string; refId: string };
  /** What right-click offers. */
  menu?: () => MenuEntry[];
}) {
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const collapsed = useCollapsed();
  const active = same(route, to);
  const waiting = asking !== undefined && asking > 0;
  return (
    <button
      type="button"
      title={collapsed ? label : drag ? 'Drag onto a canvas, or Ctrl-click to open to the side' : undefined}
      aria-label={collapsed ? label : undefined}
      draggable={drag !== undefined}
      onDragStart={(e) => drag && e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag))}
      onClick={(e) => (e.ctrlKey ? useApp.getState().openSide(to) : navigate(to))}
      onContextMenu={(e) => showContextMenu(e, menu?.() ?? [{ label: 'Open to the side', onSelect: () => useApp.getState().openSide(to) }])}
      aria-current={active ? 'page' : undefined}
      className={`relative flex h-8 w-full items-center rounded-[var(--radius-control)] text-left transition-colors ${collapsed ? 'justify-center' : 'gap-2.5 px-2'} ${active ? 'bg-selected text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
    >
      <span className="flex w-4 justify-center">{icon}</span>
      {collapsed ? (
        waiting && <span className="absolute top-1 right-1.5 size-2 rounded-full bg-attention" title="Waiting for your answer" />
      ) : (
        <>
          <span className="flex-1 truncate">{label}</span>
          {waiting && (
            <span className="rounded-full bg-attention-soft px-1.5 text-caption font-semibold text-attention" title="Waiting for your answer">
              {asking}
            </span>
          )}
          {count !== undefined && count > 0 && <span className="text-caption text-faint">{count}</span>}
        </>
      )}
    </button>
  );
}

function SectionHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-5 mb-1 flex h-6 items-center justify-between pr-1 pl-2">
      <h2 className="text-caption font-semibold text-faint">{children}</h2>
      {action}
    </div>
  );
}

/** Collapsed, a list becomes one icon that opens it as a menu. */
function ListButton({ icon, label, items }: { icon: ReactNode; label: string; items: () => MenuEntry[] }) {
  return (
    <Menu
      align="start"
      items={items()}
      trigger={(toggle) => (
        <button
          type="button"
          title={label}
          aria-label={label}
          onClick={toggle}
          className="flex h-8 w-full items-center justify-center rounded-[var(--radius-control)] text-muted transition-colors hover:bg-hover hover:text-text"
        >
          {icon}
        </button>
      )}
    />
  );
}

export function Sidebar() {
  const projects = useApp((s) => s.projects);
  const recent = useApp((s) => s.recent);
  const canvases = useApp((s) => s.canvases);
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const refresh = useApp((s) => s.refresh);
  const newProject = useApp((s) => s.newProject);
  const updateSettings = useApp((s) => s.updateSettings);
  const collapsed = useCollapsed();
  const approvals = useAi((s) => s.approvals);
  const questions = useWorkflows((s) => s.questions);

  const toggle = () => void updateSettings({ sidebarCollapsed: !collapsed });
  const [dropping, setDropping] = useState(false);

  /** A folder dragged in from File Explorer becomes a project. */
  async function onDrop(e: DragEvent) {
    setDropping(false);
    const folders = droppedFolders(e.dataTransfer);
    if (folders.length === 0) return;
    e.preventDefault();
    const linked = await linkFolders(folders);
    if (linked.length === 1) navigate({ name: 'project', id: linked[0]!.id });
  }

  function newConversation() {
    const projectId = route.name === 'project' ? route.id : route.name === 'conversation' ? (recent.find((c) => c.id === route.id)?.projectId ?? null) : null;
    void startConversation(projectId);
  }

  async function addCanvas() {
    const name = await useApp.getState().prompt({ title: 'New canvas', label: 'Name', initial: 'Canvas', confirmLabel: 'Create' });
    if (!name) return;
    const projectId = route.name === 'project' ? route.id : null;
    const canvas = await attempt(() => call('canvases.create', { name, projectId }));
    if (!canvas) return;
    await refresh();
    navigate({ name: 'canvas', id: canvas.id });
  }

  async function addProject() {
    const project = await newProject();
    if (project) navigate({ name: 'project', id: project.id });
  }

  const canvasItems = (): MenuEntry[] => [
    ...canvases.map((c) => ({ label: c.name, icon: <LayoutDashboard size={14} />, checked: route.name === 'canvas' && route.id === c.id ? true : undefined, onSelect: () => navigate({ name: 'canvas', id: c.id }) })),
    ...(canvases.length > 0 ? (['separator'] as const) : []),
    { label: 'New canvas…', icon: <Plus size={14} />, onSelect: () => void addCanvas() },
  ];
  const projectItems = (): MenuEntry[] => [
    ...projects.map((p) => ({ label: p.name, icon: <FolderGit2 size={14} />, checked: route.name === 'project' && route.id === p.id ? true : undefined, onSelect: () => navigate({ name: 'project', id: p.id }) })),
    ...(projects.length > 0 ? (['separator'] as const) : []),
    { label: 'Link a project folder…', icon: <FolderPlus size={14} />, onSelect: () => void addProject() },
  ];
  const recentItems = (): MenuEntry[] =>
    recent.length === 0
      ? [{ label: 'No conversations yet', disabled: true, onSelect: () => undefined }]
      : recent.slice(0, 12).map((c) => ({ label: c.title, icon: <Lamp state={lampFor(c, approvals.some((a) => a.conversationId === c.id))} />, onSelect: () => navigate({ name: 'conversation', id: c.id }) }));

  return (
    <nav
      aria-label="Main"
      className="relative flex h-full flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={(e) => void onDrop(e)}
    >
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-[var(--radius-panel)] border-2 border-dashed border-accent bg-accent-soft/80 p-3 text-center font-semibold">
          {collapsed ? <FolderPlus size={18} /> : 'Drop a folder to link it as a project'}
        </div>
      )}
      <div className={`drag flex h-10 flex-none items-center gap-2 ${collapsed ? 'justify-center' : 'pr-2 pl-4'}`}>
        {!collapsed && (
          <>
            <Logo />
            <span className="flex-1 text-lead font-semibold tracking-[-0.01em]">Smurfy</span>
          </>
        )}
        <IconButton label={collapsed ? 'Expand the sidebar (Ctrl B)' : 'Collapse the sidebar (Ctrl B)'} size="sm" onClick={toggle}>
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </IconButton>
      </div>

      <div className="px-2 pt-2">
        <button
          type="button"
          onClick={newConversation}
          title={collapsed ? 'New conversation (Ctrl N)' : undefined}
          aria-label={collapsed ? 'New conversation' : undefined}
          className={`flex h-8 w-full items-center rounded-[var(--radius-control)] border border-line bg-raised font-medium text-text transition-colors hover:border-line-strong ${collapsed ? 'justify-center' : 'gap-2 px-2.5'}`}
        >
          <Plus size={15} className="text-accent" />
          {!collapsed && (
            <>
              New conversation
              <span className="ml-auto font-mono text-caption text-faint">Ctrl N</span>
            </>
          )}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div className="mt-3 flex flex-col gap-px">
          <NavItem to={{ name: 'home' }} icon={<Home size={15} />} label="Home" />
          <NavItem to={{ name: 'agents' }} icon={<Bot size={15} />} label="Agents" asking={approvals.length} />
          <NavItem to={{ name: 'workflows' }} icon={<Workflow size={15} />} label="Workflows" asking={questions.length} />
          <NavItem to={{ name: 'conversations', scope: { kind: 'all' } }} icon={<MessagesSquare size={15} />} label="Conversations" count={recent.length} />
          <NavItem to={{ name: 'conversations', scope: { kind: 'unassigned' } }} icon={<Inbox size={15} />} label="Not in a project" />
        </div>

        {collapsed ? (
          <div className="mt-3 flex flex-col gap-px border-t border-line pt-3">
            <ListButton icon={<LayoutDashboard size={15} />} label="Canvases" items={canvasItems} />
            <ListButton icon={<FolderGit2 size={15} />} label="Projects" items={projectItems} />
            <ListButton icon={<History size={15} />} label="Recent conversations" items={recentItems} />
          </div>
        ) : (
          <>
            <SectionHeading
              action={
                <IconButton label="New canvas" size="sm" onClick={() => void addCanvas()}>
                  <Plus size={14} />
                </IconButton>
              }
            >
              Canvases
            </SectionHeading>
            {canvases.length === 0 ? (
              <button type="button" onClick={() => void addCanvas()} className="w-full rounded-[var(--radius-control)] px-2 py-1.5 text-left text-small text-faint hover:bg-hover hover:text-muted">
                Make a canvas to lay out your work
              </button>
            ) : (
              <div className="flex flex-col gap-px">
                {canvases.map((c) => (
                  <div key={c.id} className="group/canvas relative">
                    <NavItem to={{ name: 'canvas', id: c.id }} icon={<LayoutDashboard size={15} />} label={c.name} menu={() => canvasMenu(c)} />
                    <div className="absolute top-1 right-1 opacity-0 group-hover/canvas:opacity-100 focus-within:opacity-100">
                      <Menu
                        items={canvasMenu(c)}
                        trigger={(open) => (
                          <IconButton label={`Actions for ${c.name}`} size="sm" onClick={open}>
                            <MoreHorizontal size={14} />
                          </IconButton>
                        )}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <SectionHeading
              action={
                <IconButton label="Link a project folder" size="sm" onClick={addProject}>
                  <FolderPlus size={14} />
                </IconButton>
              }
            >
              Projects
            </SectionHeading>
            {projects.length === 0 ? (
              <button type="button" onClick={addProject} className="w-full rounded-[var(--radius-control)] px-2 py-1.5 text-left text-small text-faint hover:bg-hover hover:text-muted">
                Link a folder to start a project
              </button>
            ) : (
              <div className="flex flex-col gap-px">
                {projects.map((p) => (
                  <NavItem key={p.id} to={{ name: 'project', id: p.id }} icon={<FolderGit2 size={15} />} label={p.name} count={p.conversationCount} drag={{ kind: 'project', refId: p.id }} menu={() => projectMenu(p)} />
                ))}
              </div>
            )}

            {recent.length > 0 && (
              <>
                <SectionHeading>Recent</SectionHeading>
                <div className="flex flex-col gap-px">
                  {recent.slice(0, 8).map((c) => {
                    const active = route.name === 'conversation' && route.id === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'conversation', refId: c.id }))}
                        onClick={(e) => (e.ctrlKey ? useApp.getState().openSide({ name: 'conversation', id: c.id }) : navigate({ name: 'conversation', id: c.id }))}
                        onContextMenu={(e) => showContextMenu(e, conversationMenu(c))}
                        aria-current={active ? 'page' : undefined}
                        className={`flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2 text-left transition-colors ${active ? 'bg-selected text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
                      >
                        <span className="flex w-4 justify-center">
                          <Lamp state={lampFor(c, approvals.some((a) => a.conversationId === c.id))} />
                        </span>
                        <span className="flex-1 truncate">{c.title}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <div className="flex flex-none flex-col gap-px border-t border-line px-2 py-2">
        <NavItem to={{ name: 'accounts' }} icon={<Users size={15} />} label="Accounts" />
        <NavItem to={{ name: 'conversations', scope: { kind: 'trash' } }} icon={<Trash2 size={15} />} label="Trash" />
        <NavItem to={{ name: 'help' }} icon={<CircleHelp size={15} />} label="How to use" />
        <NavItem to={{ name: 'settings' }} icon={<Settings size={15} />} label="Settings" />
      </div>
    </nav>
  );
}
