import { ChevronLeft, ChevronRight, Columns2, Moon, PanelRight, Search, Sun } from 'lucide-react';
import { useDark } from '@/lib/hooks';
import { useApp } from '@/stores/app';
import { AccountPill } from './AccountPill';
import { IconButton, Kbd } from './ui';

function useCrumbs(): { label: string; onClick?: () => void }[] {
  const route = useApp((s) => s.route);
  const projects = useApp((s) => s.projects);
  const recent = useApp((s) => s.recent);
  const canvases = useApp((s) => s.canvases);
  const workflows = useApp((s) => s.workflows);
  const navigate = useApp((s) => s.navigate);

  switch (route.name) {
    case 'home':
      return [{ label: 'Home' }];
    case 'help':
      return [{ label: 'How to use' }];
    case 'settings':
      return [{ label: 'Settings' }];
    case 'canvas':
      return [{ label: 'Canvases' }, { label: canvases.find((c) => c.id === route.id)?.name ?? 'Canvas' }];
    case 'focus':
      return [{ label: canvases.find((c) => c.id === route.canvasId)?.name ?? 'Canvas', onClick: () => navigate({ name: 'canvas', id: route.canvasId }) }, { label: 'Focus' }];
    case 'panel': {
      const project = projects.find((p) => p.id === route.target?.projectId);
      const label = { files: 'Files', changes: 'Changes', terminal: 'Terminal', browser: 'Browser' }[route.panel];
      return project && (route.panel === 'files' || route.panel === 'changes') ? [{ label: project.name, onClick: () => navigate({ name: 'project', id: project.id }) }, { label }] : [{ label }];
    }
    case 'workflows':
      return [{ label: 'Workflows' }];
    case 'workflow':
      return [{ label: 'Workflows', onClick: () => navigate({ name: 'workflows' }) }, { label: workflows.find((w) => w.id === route.id)?.name ?? 'Workflow' }];
    case 'agents':
      return [{ label: 'Agents' }];
    case 'accounts':
      return [{ label: 'Accounts' }];
    case 'conversations':
      return [{ label: route.scope.kind === 'trash' ? 'Trash' : route.scope.kind === 'unassigned' ? 'Not in a project' : 'Conversations' }];
    case 'project':
      return [{ label: 'Projects' }, { label: projects.find((p) => p.id === route.id)?.name ?? 'Project' }];
    case 'conversation': {
      const c = recent.find((x) => x.id === route.id);
      const project = c?.projectId ? projects.find((p) => p.id === c.projectId) : null;
      return [
        project
          ? { label: project.name, onClick: () => navigate({ name: 'project', id: project.id }) }
          : { label: 'Not in a project', onClick: () => navigate({ name: 'conversations', scope: { kind: 'unassigned' } }) },
        { label: c?.title ?? 'Conversation' },
      ];
    }
  }
}

export function TopBar() {
  const crumbs = useCrumbs();
  const history = useApp((s) => s.history);
  const back = useApp((s) => s.back);
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const setPaletteOpen = useApp((s) => s.setPaletteOpen);
  const split = useApp((s) => s.other !== null);
  const dark = useDark();

  return (
    <header
      className="drag flex h-10 flex-none items-center gap-2 pl-2"
      style={{ paddingRight: 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px)' }}
    >
      <IconButton label="Back" size="sm" disabled={history.length === 0} onClick={back}>
        <ChevronLeft size={16} />
      </IconButton>
      <ol className="flex min-w-0 items-center gap-1 text-body" aria-label="Location">
        {crumbs.map((c, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 && <ChevronRight size={13} className="flex-none text-faint" />}
            {c.onClick ? (
              <button type="button" onClick={c.onClick} className="no-drag truncate rounded px-1 text-muted hover:text-text">
                {c.label}
              </button>
            ) : (
              <span className={`truncate px-1 ${i === crumbs.length - 1 ? 'font-medium text-text' : 'text-muted'}`}>{c.label}</span>
            )}
          </li>
        ))}
      </ol>

      <div className="flex-1" />

      <AccountPill />

      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        aria-label="Search conversations and projects"
        className="no-drag flex h-7 w-60 items-center gap-2 whitespace-nowrap rounded-[var(--radius-control)] border border-line bg-surface px-2 text-small text-faint transition-colors hover:border-line-strong hover:text-muted"
      >
        <Search size={13} />
        Search
        <span className="ml-auto">
          <Kbd>Ctrl K</Kbd>
        </span>
      </button>

      <IconButton
        label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        size="sm"
        onClick={() => void updateSettings({ theme: dark ? 'light' : 'dark' })}
      >
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </IconButton>
      <IconButton
        label={split ? 'Close split view' : 'Split view (Ctrl \\)'}
        size="sm"
        onClick={() => {
          const { route, onRight, openSide, closeHalf } = useApp.getState();
          if (split) closeHalf(!onRight);
          else openSide(route);
        }}
        className={split ? 'text-text' : ''}
      >
        <Columns2 size={15} />
      </IconButton>
      <IconButton
        label={settings?.dockOpen ? 'Hide side panel (Ctrl Shift B)' : 'Show side panel (Ctrl Shift B)'}
        size="sm"
        onClick={() => void updateSettings({ dockOpen: !settings?.dockOpen })}
        className={settings?.dockOpen ? 'text-text' : ''}
      >
        <PanelRight size={15} />
      </IconButton>
    </header>
  );
}
