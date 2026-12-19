import { useMemo } from 'react';
import { create } from 'zustand';
import type { AppInfo, Canvas, Conversation, ConversationScope, Project, Settings, UpdateState, WorkflowSummary, WorkTarget } from '@shared/types';
import { call } from '@/lib/api';

export type PanelName = 'files' | 'changes' | 'terminal' | 'browser';

export type Route =
  | { name: 'home' }
  | { name: 'project'; id: string }
  | { name: 'conversation'; id: string }
  | { name: 'conversations'; scope: ConversationScope }
  | { name: 'canvas'; id: string }
  /** Some cards of a canvas, filling the window. */
  | { name: 'focus'; canvasId: string; cards: string[] }
  /** A panel of the dock, as a page. */
  | { name: 'panel'; panel: PanelName; target: WorkTarget | null }
  | { name: 'workflows' }
  | { name: 'workflow'; id: string }
  | { name: 'agents' }
  | { name: 'accounts' }
  | { name: 'help' }
  | { name: 'settings' };

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void | Promise<void> };
}

export type DialogRequest =
  | {
      kind: 'prompt';
      title: string;
      label: string;
      initial: string;
      confirmLabel: string;
      resolve: (value: string | null) => void;
    }
  | {
      kind: 'confirm';
      title: string;
      body: string;
      confirmLabel: string;
      danger: boolean;
      resolve: (ok: boolean) => void;
    }
  | { kind: 'new-project'; resolve: (project: Project | null) => void }
  | { kind: 'choose'; title: string; options: ChoiceOption[]; browse: string | null; resolve: (id: string | null) => void };

/** What `choose` returns when its Browse button was clicked. */
export const CHOSE_BROWSE = ':browse';

export interface ChoiceOption {
  id: string;
  label: string;
  detail?: string;
  current?: boolean;
}

interface AppState {
  /** The half of the window the user is working in. Navigation happens here. */
  route: Route;
  /** The other half in a split view, or null. */
  other: Route | null;
  /** Which half `route` is, in a split view. */
  onRight: boolean;
  history: { route: Route; onRight: boolean }[];
  info: AppInfo | null;
  settings: Settings | null;
  projects: Project[];
  canvases: Canvas[];
  workflows: WorkflowSummary[];
  update: UpdateState | null;
  /** The window that offers a new version: shown by itself when one is found, and from the status bar. */
  updateOpen: boolean;
  recent: Conversation[];
  /** Bumped after any change, so open pages know to reload. */
  version: number;
  toasts: Toast[];
  dialog: DialogRequest | null;
  paletteOpen: boolean;
  /** Which small window is open: Go to file, or the keyboard shortcuts. */
  overlay: 'go-to-file' | 'shortcuts' | null;
  dockTab: PanelName | 'activity';
  /** A file the Files panel should show, and the line to go to. */
  fileRequest: { target: WorkTarget; relPath: string; line: number | null; seq: number } | null;

  boot(): Promise<void>;
  navigate(route: Route): void;
  back(): void;
  /** Shows a page in the other half, splitting the window if needed. */
  openSide(route: Route): void;
  /** Makes a half the one that navigation happens in. */
  activate(right: boolean): void;
  closeHalf(right: boolean): void;
  /** Shows a panel in the dock, opening the dock if it is hidden. */
  showInDock(tab: PanelName | 'activity'): void;
  refresh(): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  toast(message: string, options?: { tone?: Toast['tone']; action?: Toast['action'] }): void;
  dismissToast(id: number): void;
  prompt(options: { title: string; label: string; initial?: string; confirmLabel?: string }): Promise<string | null>;
  confirm(options: { title: string; body: string; confirmLabel: string; danger?: boolean }): Promise<boolean>;
  newProject(): Promise<Project | null>;
  /** `browse`: the label of a button beside Cancel that browses for a folder instead. Choosing it returns CHOSE_BROWSE. */
  choose(title: string, options: ChoiceOption[], browse?: string): Promise<string | null>;
  closeDialog(): void;
  setPaletteOpen(open: boolean): void;
  setOverlay(overlay: AppState['overlay']): void;
  /** Shows a file in the Files panel of the side panel. */
  showFile(target: WorkTarget, relPath: string, line?: number): void;
}

const PLACE_KEY = 'smurfy.place'; // UI position only; nothing sensitive is kept in localStorage.
let toastSeq = 0;

interface Place {
  route: Route;
  other: Route | null;
  onRight: boolean;
}

function savedPlace(): Place {
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    if (raw) return JSON.parse(raw) as Place;
  } catch {
    // Ignore a damaged value.
  }
  return { route: { name: 'home' }, other: null, onRight: false };
}

export const useApp = create<AppState>((set, get) => ({
  route: { name: 'home' },
  other: null,
  onRight: false,
  history: [],
  info: null,
  settings: null,
  projects: [],
  canvases: [],
  workflows: [],
  update: null,
  updateOpen: false,
  recent: [],
  version: 0,
  toasts: [],
  dialog: null,
  paletteOpen: false,
  overlay: null,
  dockTab: 'files',
  fileRequest: null,

  async boot() {
    const [info, settings, projects, recent, canvases, workflows] = await Promise.all([
      call('app.info'),
      call('settings.get'),
      call('projects.list'),
      call('conversations.list', { scope: { kind: 'all' } }),
      call('canvases.list'),
      call('workflows.list'),
    ]);
    // Return to where the user was, if it still exists.
    const exists = (r: Route) =>
      r.name === 'conversation'
        ? recent.some((c) => c.id === r.id)
        : r.name === 'project'
          ? projects.some((p) => p.id === r.id)
          : r.name === 'canvas'
            ? canvases.some((c) => c.id === r.id)
            : r.name === 'workflow'
              ? workflows.some((w) => w.id === r.id)
            : r.name === 'focus'
              ? canvases.some((c) => c.id === r.canvasId)
              : r.name === 'panel' && r.target
                ? projects.some((p) => p.id === r.target!.projectId)
                : true;
    const saved = savedPlace();
    set({
      info,
      settings,
      projects,
      recent,
      canvases,
      workflows,
      route: exists(saved.route) ? saved.route : { name: 'home' },
      other: saved.other && exists(saved.other) ? saved.other : null,
      onRight: saved.onRight,
    });
  },

  navigate(route) {
    const { route: current, onRight, history } = get();
    if (JSON.stringify(current) === JSON.stringify(route)) return;
    set({ route, history: [...history.slice(-30), { route: current, onRight }] });
    if (route.name === 'project') void call('projects.touch', { id: route.id }).catch(() => undefined);
  },

  back() {
    const history = [...get().history];
    const previous = history.pop();
    if (!previous) return;
    if (get().other && previous.onRight !== get().onRight) get().activate(previous.onRight);
    set({ route: previous.route, history });
  },

  openSide(route) {
    const { other, onRight } = get();
    if (!other) set({ other: get().route, route, onRight: true });
    else {
      get().activate(!onRight);
      get().navigate(route);
    }
  },

  activate(right) {
    const { route, other, onRight } = get();
    if (other && right !== onRight) set({ route: other, other: route, onRight: right });
  },

  closeHalf(right) {
    const { other, onRight } = get();
    if (other) set(right === onRight ? { route: other, other: null, onRight: false } : { other: null, onRight: false });
  },

  showInDock(dockTab) {
    set({ dockTab });
    if (!get().settings?.dockOpen) void get().updateSettings({ dockOpen: true });
  },

  async refresh() {
    const [projects, recent, canvases] = await Promise.all([
      call('projects.list'),
      call('conversations.list', { scope: { kind: 'all' } }),
      call('canvases.list'),
    ]);
    set({ projects, recent, canvases, version: get().version + 1 });
  },

  async updateSettings(patch) {
    const previous = get().settings;
    if (previous) set({ settings: { ...previous, ...patch } });
    try {
      set({ settings: await call('settings.update', patch) });
    } catch (error) {
      set({ settings: previous });
      get().toast((error as Error).message, { tone: 'error' });
    }
  },

  toast(message, options = {}) {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, message, tone: options.tone ?? 'info', action: options.action }] });
    setTimeout(() => get().dismissToast(id), options.action ? 8000 : 4500);
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },

  prompt({ title, label, initial = '', confirmLabel = 'Save' }) {
    return new Promise((resolve) => set({ dialog: { kind: 'prompt', title, label, initial, confirmLabel, resolve } }));
  },

  confirm({ title, body, confirmLabel, danger = false }) {
    return new Promise((resolve) => set({ dialog: { kind: 'confirm', title, body, confirmLabel, danger, resolve } }));
  },

  newProject() {
    return new Promise((resolve) => set({ dialog: { kind: 'new-project', resolve } }));
  },

  choose(title, options, browse) {
    return new Promise((resolve) => set({ dialog: { kind: 'choose', title, options, browse: browse ?? null, resolve } }));
  },

  closeDialog() {
    set({ dialog: null });
  },

  setOverlay(overlay) {
    set({ overlay, paletteOpen: false });
  },

  showFile(target, relPath, line) {
    set({ fileRequest: { target, relPath, line: line ?? null, seq: (get().fileRequest?.seq ?? 0) + 1 } });
    get().showInDock('files');
  },

  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },
}));

useApp.subscribe(({ route, other, onRight, settings }, before) => {
  if (settings && (route !== before.route || other !== before.other || onRight !== before.onRight)) localStorage.setItem(PLACE_KEY, JSON.stringify({ route, other, onRight }));
});

/** Runs an action and shows its error as a toast. Returns undefined if it failed. */
export async function attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch (error) {
    useApp.getState().toast((error as Error).message, { tone: 'error' });
    return undefined;
  }
}

/** The folder the current page is about: a project's, or the own copy of the conversation that is open. */
export function useWorkTarget(): WorkTarget | null {
  const key = useApp((s) => {
    const { route } = s;
    if (route.name === 'panel') return route.target ? `${route.target.projectId}|${route.target.copyOf ?? ''}` : '';
    if (route.name === 'project') return `${route.id}|`;
    if (route.name === 'conversation') {
      const c = s.recent.find((x) => x.id === route.id);
      return c?.projectId ? `${c.projectId}|${c.copyBranch ? c.id : ''}` : '';
    }
    if (route.name === 'workflow') {
      const projectId = s.workflows.find((w) => w.id === route.id)?.projectId;
      return projectId ? `${projectId}|` : '';
    }
    if (route.name === 'canvas' || route.name === 'focus') {
      const id = route.name === 'canvas' ? route.id : route.canvasId;
      const projectId = s.canvases.find((c) => c.id === id)?.projectId;
      return projectId ? `${projectId}|` : '';
    }
    return '';
  });
  return useMemo(() => {
    const [projectId, copyOf] = key.split('|');
    return projectId ? { projectId, copyOf: copyOf || null } : null;
  }, [key]);
}
