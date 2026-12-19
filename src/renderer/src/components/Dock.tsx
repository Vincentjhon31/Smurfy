// The side panel: files, git changes, terminals, the browser and recent activity of what you are working on.
import { Files, GitCompare, Globe, History, PanelRightOpen, SquareTerminal } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import type { ActivityEntry, WorkTarget } from '@shared/types';
import { call, on } from '@/lib/api';
import { fullTime, relativeTime } from '@/lib/format';
import { useApp, useWorkTarget, type PanelName } from '@/stores/app';
import { BrowserPanel } from './panels/BrowserPanel';
import { ChangesPanel } from './panels/ChangesPanel';
import { IconButton } from './ui';

// Loaded when first opened: code colors and the terminal are large.
const FilesPanel = lazy(() => import('./panels/FilesPanel').then((m) => ({ default: m.FilesPanel })));
const TerminalPanel = lazy(() => import('./panels/TerminalPanel').then((m) => ({ default: m.TerminalPanel })));

const tabs: [PanelName | 'activity', string, ReactNode][] = [
  ['files', 'Files', <Files key="f" size={15} />],
  ['changes', 'Changes', <GitCompare key="c" size={15} />],
  ['terminal', 'Terminal', <SquareTerminal key="t" size={15} />],
  ['browser', 'Browser', <Globe key="b" size={15} />],
  ['activity', 'Activity', <History key="a" size={15} />],
];

export function Dock() {
  const tab = useApp((s) => s.dockTab);
  const target = useWorkTarget();
  const { showInDock, openSide } = useApp.getState();
  return (
    <aside aria-label="Side panel" className="flex h-full flex-col">
      <div role="tablist" aria-label="Side panel" className="flex h-10 flex-none items-center gap-0.5 border-b border-line px-2">
        {tabs.map(([id, label, icon]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            aria-label={label}
            title={label}
            onClick={() => showInDock(id)}
            className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-small font-medium transition-colors ${tab === id ? 'bg-selected text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
          >
            {icon}
            {tab === id && label}
          </button>
        ))}
        <span className="flex-1" />
        {tab !== 'activity' && (
          <IconButton label="Open in the other half of the window" size="sm" onClick={() => openSide({ name: 'panel', panel: tab, target })}>
            <PanelRightOpen size={14} />
          </IconButton>
        )}
      </div>
      <div className="min-h-0 flex-1">{tab === 'activity' ? <ActivityPanel /> : <Panel panel={tab} target={target} />}</div>
    </aside>
  );
}

/** One panel, in the dock or as a page of its own. */
export function Panel(props: { panel: PanelName; target: WorkTarget | null; wide?: boolean }) {
  return (
    <Suspense>
      <PanelContent {...props} />
    </Suspense>
  );
}

function PanelContent({ panel, target, wide = false }: { panel: PanelName; target: WorkTarget | null; wide?: boolean }) {
  if (panel === 'terminal') return <TerminalPanel target={target} />;
  if (panel === 'browser') return <BrowserPanel />;
  if (!target) return <p className="p-4 text-small text-muted">Open a project or one of its conversations to see its {panel === 'files' ? 'files' : 'changes'} here.</p>;
  return panel === 'files' ? <FilesPanel target={target} wide={wide} /> : <ChangesPanel target={target} wide={wide} />;
}

function ActivityPanel() {
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const navigate = useApp((s) => s.navigate);

  useEffect(() => {
    void call('activity.list', { limit: 100 }).then(setEntries).catch(() => undefined);
    return on('activity.added', (entry) => setEntries((list) => [entry, ...list].slice(0, 200)));
  }, []);

  if (entries.length === 0) return <p className="p-4 text-small text-muted">Nothing yet. What you do in Smurfy is listed here.</p>;
  return (
    <ol className="h-full overflow-y-auto py-2">
      {entries.map((e) => {
        const target = e.conversationId ? { name: 'conversation' as const, id: e.conversationId } : e.projectId ? { name: 'project' as const, id: e.projectId } : null;
        return (
          <li key={e.id}>
            <button
              type="button"
              disabled={!target || e.kind.endsWith('purged') || e.kind.endsWith('removed')}
              onClick={() => target && navigate(target)}
              className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-hover disabled:hover:bg-transparent"
            >
              <span className="text-small text-text">{e.message}</span>
              <span className="text-caption text-faint" title={fullTime(e.createdAt)}>
                {relativeTime(e.createdAt)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
