import { X } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { UpdateState } from '@shared/types';
import { call, on } from '@/lib/api';
import { attempt, useApp, type Route } from '@/stores/app';
import { CommandPalette } from '@/components/CommandPalette';
import { ContextMenuHost } from '@/components/ContextMenu';
import { GoToFile } from '@/components/GoToFile';
import { Shortcuts } from '@/components/Shortcuts';
import { Dock, Panel } from '@/components/Dock';
import { openInBrowser } from '@/components/panels/BrowserPanel';
import { localLink } from '@/lib/localLink';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { DialogHost, ToastHost } from '@/components/Overlays';
import { Sidebar } from '@/components/Sidebar';
import { StatusBar } from '@/components/StatusBar';
import { TopBar } from '@/components/TopBar';
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { loadApprovals, loadProviders, useAi } from '@/stores/ai';
import { AgentsPage } from '@/pages/AgentsPage';
import { AccountsPage } from '@/pages/AccountsPage';
import { ConversationPage } from '@/pages/ConversationPage';
import { ConversationsPage } from '@/pages/ConversationsPage';
import { HomePage } from '@/pages/HomePage';
import { ProjectPage } from '@/pages/ProjectPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { WorkflowsPage } from '@/pages/WorkflowsPage';
import { loadWorkflows } from '@/stores/workflows';

// Loaded when first opened: the canvas library is large.
const HelpPage = lazy(() => import('@/pages/HelpPage').then((m) => ({ default: m.HelpPage })));
const CanvasPage = lazy(() => import('@/pages/CanvasPage').then((m) => ({ default: m.CanvasPage })));
const FocusPage = lazy(() => import('@/pages/FocusPage').then((m) => ({ default: m.FocusPage })));
const WorkflowPage = lazy(() => import('@/pages/WorkflowPage').then((m) => ({ default: m.WorkflowPage })));

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <HomePage />;
    case 'project':
      return <ProjectPage key={route.id} id={route.id} />;
    case 'conversation':
      return <ConversationPage key={route.id} id={route.id} />;
    case 'conversations':
      return <ConversationsPage scope={route.scope} />;
    case 'canvas':
      return <CanvasPage key={route.id} id={route.id} />;
    case 'focus':
      return <FocusPage key={route.canvasId} canvasId={route.canvasId} cards={route.cards} />;
    case 'panel':
      return <Panel key={route.panel} panel={route.panel} target={route.target} wide />;
    case 'workflows':
      return <WorkflowsPage />;
    case 'workflow':
      return <WorkflowPage key={route.id} id={route.id} />;
    case 'agents':
      return <AgentsPage />;
    case 'accounts':
      return <AccountsPage />;
    case 'help':
      return <HelpPage />;
    case 'settings':
      return <SettingsPage />;
  }
}

/** A thin vertical strip that resizes the panel beside it and saves the width when released. */
function ResizeHandle({ side, width, min, max, onCommit }: { side: 'left' | 'right'; width: number; min: number; max: number; onCommit: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    start.current = { x: e.clientX, w: width };
    document.body.dataset.resizing = '';
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const delta = side === 'left' ? e.clientX - start.current.x : start.current.x - e.clientX;
    const next = Math.round(Math.min(max, Math.max(min, start.current.w + delta)));
    document.documentElement.style.setProperty(side === 'left' ? '--sidebar-w' : '--dock-w', `${next}px`);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const delta = side === 'left' ? e.clientX - start.current.x : start.current.x - e.clientX;
    start.current = null;
    delete document.body.dataset.resizing;
    onCommit(Math.round(Math.min(max, Math.max(min, width + delta))));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? 'Resize sidebar' : 'Resize side panel'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onLostPointerCapture={() => {
        start.current = null;
        delete document.body.dataset.resizing;
      }}
      className="group relative z-10 w-0 cursor-col-resize"
    >
      <div className="absolute inset-y-0 -left-1 w-2 group-hover:bg-accent/30" />
    </div>
  );
}

/** The page area: one page, or two side by side. */
function Halves() {
  const { route, other, onRight, activate, closeHalf } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(() => Number(localStorage.getItem('smurfy.split')) || 50);
  const halves = other ? (onRight ? [other, route] : [route, other]) : [route];

  return (
    <div ref={box} className="flex min-w-0 flex-1">
      {halves.map((r, i) => {
        const right = i === 1;
        const active = !other || right === onRight;
        return (
          <div key={i} className="contents">
            {right && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the two halves"
                className="group relative z-10 w-0 cursor-col-resize"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  document.body.dataset.resizing = '';
                }}
                onLostPointerCapture={() => delete document.body.dataset.resizing}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  const { left, width } = box.current!.getBoundingClientRect();
                  setShare(Math.min(80, Math.max(20, ((e.clientX - left) / width) * 100)));
                }}
                onPointerUp={() => localStorage.setItem('smurfy.split', String(share))}
              >
                <div className="absolute inset-y-0 -left-1 w-2 group-hover:bg-accent/30" />
              </div>
            )}
            <main
              aria-label={other ? (right ? 'Right half' : 'Left half') : undefined}
              onPointerDownCapture={() => activate(right)}
              onFocusCapture={() => activate(right)}
              style={other && !right ? { width: `${share}%` } : undefined}
              className={`relative min-w-0 border-t border-l bg-surface ${other && !right ? 'flex-none' : 'flex-1'} ${right ? '' : 'rounded-tl-[var(--radius-panel)]'} ${other && active ? 'border-t-accent border-l-line' : 'border-line'}`}
            >
              <div className="h-full overflow-y-auto">
                <ErrorBoundary key={JSON.stringify(r)}>
                  <Suspense>
                    <Page route={r} />
                  </Suspense>
                </ErrorBoundary>
              </div>
              {other && (
                <button
                  type="button"
                  aria-label={right ? 'Close the right half' : 'Close the left half'}
                  title="Close this half"
                  onPointerDownCapture={(e) => e.stopPropagation()}
                  onClick={() => closeHalf(right)}
                  className="absolute top-1 right-1 z-20 flex size-5 items-center justify-center rounded-full border border-line bg-raised text-muted hover:text-text"
                >
                  <X size={11} />
                </button>
              )}
            </main>
          </div>
        );
      })}
    </div>
  );
}

export function App() {
  const settings = useApp((s) => s.settings);
  const overlay = useApp((s) => s.overlay);
  const boot = useApp((s) => s.boot);
  const updateSettings = useApp((s) => s.updateSettings);

  useEffect(() => {
    void boot().catch((e: Error) => useApp.getState().toast(`Smurfy couldn't load your data: ${e.message}`, { tone: 'error' }));
  }, [boot]);

  // Switch every color at once when the theme changes, instead of animating buttons from the old theme.
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      const root = document.documentElement;
      root.classList.add('no-transitions');
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('no-transitions')));
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    void loadProviders();
    void loadApprovals();
    void loadWorkflows().catch(() => undefined);
    const showUpdate = (update: UpdateState) => useApp.setState({ update });
    void call('updates.state').then(showUpdate, () => undefined);
    localLink.open = (url) => {
      const { route, other, showInDock } = useApp.getState();
      const showing = [route, other].some((x) => x?.name === 'panel' && x.panel === 'browser');
      if (!showing) showInDock('browser');
      void openInBrowser(url);
    };
    const stops = [
      on('approvals.changed', () => void loadApprovals()),
      on('workflow.open', ({ id }) => useApp.getState().navigate({ name: 'workflow', id })),
      on('workflows.changed', () => void loadWorkflows().catch(() => undefined)),
      on('conversation.open', ({ id }) => useApp.getState().navigate({ name: 'conversation', id })),
      on('updates.changed', showUpdate),
      on('accounts.changed', () => void loadProviders()),
      on('signin.changed', (update) => {
        useAi.getState().setSignIn(update);
        const { toast } = useApp.getState();
        if (update.phase === 'finished') toast(update.message ?? 'Signed in', { tone: update.message ? 'error' : 'info' });
        if (update.phase === 'failed') toast(`Sign-in didn't finish. ${update.message ?? ''}`.trim(), { tone: 'error' });
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  // Keep lists fresh when the main process changes a conversation (other windows, background work).
  // Several changes often come together; one reload covers them.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = on('conversations.changed', () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void useApp.getState().refresh();
      }, 80);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const state = useApp.getState();
      const mod = e.ctrlKey || e.metaKey;
      // In a terminal, keys belong to the program running there. Only combinations with Shift are Smurfy's.
      if (!e.shiftKey && e.target instanceof Element && e.target.closest('.xterm')) return;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        state.setPaletteOpen(!state.paletteOpen);
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        const route = state.route;
        const projectId = route.name === 'project' ? route.id : route.name === 'conversation' ? (state.recent.find((c) => c.id === route.id)?.projectId ?? null) : null;
        const c = await attempt(() => call('conversations.create', { projectId }));
        if (c) {
          await state.refresh();
          state.navigate({ name: 'conversation', id: c.id });
        }
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        state.setOverlay(state.overlay === 'go-to-file' ? null : 'go-to-file');
      } else if (mod && e.key === '/') {
        e.preventDefault();
        state.setOverlay(state.overlay === 'shortcuts' ? null : 'shortcuts');
      } else if (mod && e.key === ',') {
        e.preventDefault();
        state.navigate({ name: 'settings' });
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        if (state.other) state.closeHalf(!state.onRight);
        else state.openSide(state.route);
      } else if (mod && e.shiftKey && ['e', 'g', 't', 'l'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        state.showInDock(({ e: 'files', g: 'changes', t: 'terminal', l: 'browser' } as const)[e.key.toLowerCase() as 'e' | 'g' | 't' | 'l']);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        void state.updateSettings({ dockOpen: !state.settings?.dockOpen });
      } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        void state.updateSettings({ sidebarCollapsed: !state.settings?.sidebarCollapsed });
      } else if (e.altKey && e.key === 'ArrowLeft') {
        state.back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!settings) return;
    document.documentElement.style.setProperty('--sidebar-w', `${settings.sidebarWidth}px`);
    document.documentElement.style.setProperty('--dock-w', `${settings.dockWidth}px`);
  }, [settings?.sidebarWidth, settings?.dockWidth]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!settings) return <div className="drag h-full" />;

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="flex-none" style={{ width: settings.sidebarCollapsed ? 52 : 'var(--sidebar-w)' }}>
          <Sidebar />
        </div>
        {!settings.sidebarCollapsed && <ResizeHandle side="left" width={settings.sidebarWidth} min={200} max={420} onCommit={(sidebarWidth) => void updateSettings({ sidebarWidth })} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <div className="flex min-h-0 flex-1">
            <Halves />
            {settings.dockOpen && (
              <>
                <ResizeHandle side="right" width={settings.dockWidth} min={260} max={Math.max(640, Math.min(1200, window.innerWidth - 620))} onCommit={(dockWidth) => void updateSettings({ dockWidth })} />
                <div className="flex-none border-t border-l border-line bg-surface" style={{ width: 'var(--dock-w)' }}>
                  <ErrorBoundary>
                    <Dock />
                  </ErrorBoundary>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      <StatusBar />
      <CommandPalette />
      <ContextMenuHost />
      {overlay === 'go-to-file' && <GoToFile />}
      {overlay === 'shortcuts' && <Shortcuts />}
      <UpdatePrompt />
      <DialogHost />
      <ToastHost />
    </div>
  );
}
