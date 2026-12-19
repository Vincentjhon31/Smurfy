// Ctrl+K: search conversations (titles and message text) and projects, or run a command.
import { CircleHelp, Columns2, File, FolderGit2, Keyboard, FolderPlus, LayoutDashboard, MessageSquare, MessageSquarePlus, Moon, PanelLeft, PanelRight, Search, Settings, Workflow } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SearchHit } from '@shared/types';
import { call } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { attempt, useApp } from '@/stores/app';
import { createWorkflow } from '@/pages/WorkflowsPage';
import { Kbd, Snippet } from './ui';

interface Item {
  key: string;
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  right?: string;
  run: () => void | Promise<void>;
}

export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen);
  const setOpen = useApp((s) => s.setPaletteOpen);
  if (!open) return null;
  return <PaletteBody close={() => setOpen(false)} />;
}

function PaletteBody({ close }: { close: () => void }) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const query = useDebounced(text, 120);
  const listRef = useRef<HTMLUListElement>(null);
  const { navigate, refresh, newProject, updateSettings, settings } = useApp.getState();

  useEffect(() => {
    let live = true;
    if (!query.trim()) {
      setHits([]);
      return;
    }
    call('search.query', { text: query, limit: 20 })
      .then((r) => live && setHits(r))
      .catch(() => live && setHits([]));
    return () => {
      live = false;
    };
  }, [query]);

  const commands: Item[] = useMemo(
    () => [
      {
        key: 'new-conversation',
        icon: <MessageSquarePlus size={15} />,
        title: 'New conversation',
        right: 'Ctrl N',
        run: async () => {
          const c = await attempt(() => call('conversations.create', { projectId: null }));
          if (c) {
            await refresh();
            navigate({ name: 'conversation', id: c.id });
          }
        },
      },
      {
        key: 'new-project',
        icon: <FolderPlus size={15} />,
        title: 'Link a project folder',
        run: async () => {
          const p = await newProject();
          if (p) navigate({ name: 'project', id: p.id });
        },
      },
      { key: 'new-workflow', icon: <Workflow size={15} />, title: 'New workflow', run: () => createWorkflow() },
      { key: 'go-to-file', icon: <File size={15} />, title: 'Go to file', right: 'Ctrl P', run: () => useApp.getState().setOverlay('go-to-file') },
      { key: 'shortcuts', icon: <Keyboard size={15} />, title: 'Keyboard shortcuts', right: 'Ctrl /', run: () => useApp.getState().setOverlay('shortcuts') },
      ...(
        [
          ['files', 'Show files', 'E'],
          ['changes', 'Show git changes', 'G'],
          ['terminal', 'Show the terminal', 'T'],
          ['browser', 'Show the browser', 'L'],
        ] as const
      ).map(([panel, title, letter]) => ({ key: panel, icon: <PanelRight size={15} />, title, right: `Ctrl Shift ${letter}`, run: () => useApp.getState().showInDock(panel) })),
      {
        key: 'split',
        icon: <Columns2 size={15} />,
        title: useApp.getState().other ? 'Close split view' : 'Split view',
        right: 'Ctrl \\',
        run: () => {
          const { other, route, onRight, openSide, closeHalf } = useApp.getState();
          if (other) closeHalf(!onRight);
          else openSide(route);
        },
      },
      { key: 'help', icon: <CircleHelp size={15} />, title: 'How to use Smurfy', run: () => navigate({ name: 'help' }) },
      { key: 'settings', icon: <Settings size={15} />, title: 'Open settings', right: 'Ctrl ,', run: () => navigate({ name: 'settings' }) },
      {
        key: 'theme',
        icon: <Moon size={15} />,
        title: 'Switch between light and dark theme',
        run: () => updateSettings({ theme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark' }),
      },
      {
        key: 'dock',
        icon: <PanelRight size={15} />,
        title: settings?.dockOpen ? 'Hide side panel' : 'Show side panel',
        right: 'Ctrl Shift B',
        run: () => updateSettings({ dockOpen: !settings?.dockOpen }),
      },
      {
        key: 'sidebar',
        icon: <PanelLeft size={15} />,
        title: settings?.sidebarCollapsed ? 'Expand the sidebar' : 'Collapse the sidebar to icons',
        right: 'Ctrl B',
        run: () => updateSettings({ sidebarCollapsed: !settings?.sidebarCollapsed }),
      },
    ],
    [navigate, refresh, newProject, updateSettings, settings?.dockOpen, settings?.sidebarCollapsed],
  );

  const items: Item[] = useMemo(() => {
    const t = text.trim().toLowerCase();
    const matchingCommands = t ? commands.filter((c) => c.title.toLowerCase().includes(t)) : commands;
    const found: Item[] = hits.map((h) => ({
      key: `${h.kind}-${h.id}`,
      icon: h.kind === 'project' ? <FolderGit2 size={15} /> : <MessageSquare size={15} />,
      title: h.title,
      detail: h.snippet ? <Snippet text={h.snippet} /> : (h.projectName ?? undefined),
      right: h.kind === 'conversation' ? relativeTime(h.updatedAt) : 'Project',
      run: () => navigate(h.kind === 'project' ? { name: 'project', id: h.id } : { name: 'conversation', id: h.id }),
    }));
    const canvases: Item[] = useApp
      .getState()
      .canvases.filter((c) => t && c.name.toLowerCase().includes(t))
      .map((c) => ({ key: `canvas-${c.id}`, icon: <LayoutDashboard size={15} />, title: c.name, right: 'Canvas', run: () => navigate({ name: 'canvas', id: c.id }) }));
    const workflows: Item[] = useApp
      .getState()
      .workflows.filter((w) => t && w.name.toLowerCase().includes(t))
      .map((w) => ({ key: `workflow-${w.id}`, icon: <Workflow size={15} />, title: w.name, right: 'Workflow', run: () => navigate({ name: 'workflow', id: w.id }) }));
    return [...workflows, ...canvases, ...found, ...matchingCommands];
  }, [text, hits, commands, navigate]);

  useEffect(() => setActive(0), [items.length, query]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  async function choose(item: Item | undefined) {
    if (!item) return;
    close();
    await item.run();
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/25 pt-[12vh]" onMouseDown={close}>
      <div
        role="dialog"
        aria-label="Search and commands"
        className="flex h-fit max-h-[64vh] w-[min(640px,92vw)] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-raised shadow-float"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search size={16} className="text-faint" />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, items.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                void choose(items[active]);
              }
            }}
            placeholder="Search conversations and projects, or type a command"
            aria-label="Search"
            className="h-12 flex-1 bg-transparent text-lead outline-none placeholder:text-faint"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul ref={listRef} role="listbox" className="overflow-y-auto p-1.5">
          {items.length === 0 && <li className="px-3 py-6 text-center text-muted">Nothing matches “{text.trim()}”.</li>}
          {items.map((item, i) => (
            <li key={item.key} role="option" aria-selected={i === active} data-active={i === active}>
              <button
                type="button"
                onMouseMove={() => setActive(i)}
                onClick={() => void choose(item)}
                className={`flex w-full items-start gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-left ${i === active ? 'bg-selected' : ''}`}
              >
                <span className="mt-0.5 text-muted">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-text">{item.title}</span>
                  {item.detail && <span className="block truncate text-small text-muted">{item.detail}</span>}
                </span>
                {item.right && <span className="mt-0.5 flex-none text-caption text-faint">{item.right}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
