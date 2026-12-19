// The built-in browser. Web pages are strangers: each runs in its own sandboxed process, in a session of its own,
// without a preload, so nothing of Smurfy is reachable from them. They are drawn over a spot the page reserves.
import { randomUUID } from 'node:crypto';
import { BrowserWindow, clipboard, Menu, session, WebContentsView, type WebContents } from 'electron';
import { isLocalHost, isWebAddress, toAddress } from '@shared/address';
import type { IpcEventName, IpcEvents } from '@shared/ipc';
import type { BrowserState, BrowserTab } from '@shared/types';
import { UserError } from './services/context';

const PARTITION = 'persist:browser';
const MAX_TABS = 30;

interface Tab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  error: string | null;
  view: WebContentsView | null; // made when the tab is first shown
}
export interface SavedTabs {
  tabs: { url: string; title: string }[];
  active: number;
}

export interface BrowserDeps {
  window(): BrowserWindow | null;
  emit<E extends IpcEventName>(event: E, payload: IpcEvents[E]): void;
  load(): SavedTabs | null;
  save(tabs: SavedTabs): void;
  log(message: string): void;
}

export function createBrowser(deps: BrowserDeps) {
  const pages = session.fromPartition(PARTITION);
  const tabs: Tab[] = [];
  let activeId: string | null = null;
  let spot: { x: number; y: number; width: number; height: number } | null = null;
  let shown: WebContentsView | null = null;
  let closing = false;

  // No page gets the camera, the microphone, the location or notifications. Writing to the clipboard needs a click anyway.
  pages.setPermissionRequestHandler((_wc, permission, answer) => answer(permission === 'clipboard-sanitized-write'));
  pages.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  // Development servers sign their own certificates. Trusted on this computer only; everywhere else the normal rules apply.
  pages.setCertificateVerifyProc(({ hostname }, answer) => answer(isLocalHost(hostname) ? 0 : -3));
  pages.on('will-download', (event, item) => {
    event.preventDefault();
    deps.emit('browser.notice', { message: `“${item.getFilename()}” was not downloaded. Open the page in your own browser to download files.` });
  });

  const saved = deps.load();
  for (const t of saved?.tabs ?? []) if (isWebAddress(t.url)) tabs.push({ id: randomUUID(), title: t.title, url: t.url, loading: false, error: null, view: null });
  activeId = tabs[saved?.active ?? 0]?.id ?? tabs[0]?.id ?? null;

  const find = (id: string): Tab => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) throw new UserError('That tab is closed.');
    return tab;
  };
  /** The window, unless it is closing: touching a closed window is an error that would keep the app from ending. */
  const liveWindow = () => {
    const window = deps.window();
    return window && !window.isDestroyed() ? window : null;
  };
  const contentsOf = (tab: Tab): WebContents | null => (tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);

  function state(): BrowserState {
    return {
      activeId,
      tabs: tabs.map((t): BrowserTab => {
        const history = contentsOf(t)?.navigationHistory;
        return { id: t.id, title: t.title, url: t.url, loading: t.loading, error: t.error, canGoBack: history?.canGoBack() ?? false, canGoForward: history?.canGoForward() ?? false };
      }),
    };
  }
  function changed(): void {
    if (closing) return;
    deps.emit('browser.changed', state());
    deps.save({ tabs: tabs.map(({ url, title }) => ({ url, title })), active: Math.max(0, tabs.findIndex((t) => t.id === activeId)) });
  }

  function viewOf(tab: Tab): WebContentsView {
    if (tab.view && !tab.view.webContents.isDestroyed()) return tab.view;
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false, devTools: true },
    });
    tab.view = view;
    const wc = view.webContents;
    view.setBackgroundColor('#ffffff'); // what pages expect behind them
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebAddress(url)) open(url);
      return { action: 'deny' };
    });
    // Links may lead to web pages only, in the page itself and in its frames: never to files or other programs.
    const stay = (event: { preventDefault(): void; url: string }) => {
      if (!isWebAddress(event.url) && event.url !== 'about:blank' && !event.url.startsWith('blob:') && event.url !== 'about:srcdoc') event.preventDefault();
    };
    wc.on('will-navigate', stay);
    wc.on('will-frame-navigate', stay);
    wc.on('will-redirect', stay);
    wc.on('page-title-updated', (_e, title) => update(tab, { title }));
    wc.on('did-start-loading', () => update(tab, { loading: true }));
    wc.on('did-stop-loading', () => update(tab, { loading: false }));
    wc.on('did-navigate', (_e, url) => update(tab, { url, error: null }));
    wc.on('did-navigate-in-page', (_e, url, isMain) => isMain && update(tab, { url }));
    wc.on('did-fail-load', (_e, code, description, url, isMain) => {
      if (isMain && code !== -3) update(tab, { url: url || tab.url, error: explain(description, url), loading: false }); // -3: replaced by another load
    });
    wc.on('render-process-gone', (_e, { reason }) => update(tab, { error: `This page stopped working (${reason}). Reload to try again.`, loading: false }));
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      if (key === 'f5' || (input.control && key === 'r')) {
        event.preventDefault();
        wc.reload();
      } else if (key === 'f12') {
        event.preventDefault();
        wc.openDevTools({ mode: 'detach' });
      }
    });
    wc.on('context-menu', (_e, p) => {
      const menu = Menu.buildFromTemplate([
        ...(isWebAddress(p.linkURL) ? [{ label: 'Open link in new tab', click: () => void open(p.linkURL) }, { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' as const }] : []),
        ...(p.isEditable ? [{ role: 'cut' as const }, { role: 'copy' as const }, { role: 'paste' as const }] : p.selectionText ? [{ role: 'copy' as const }] : []),
        { label: 'Reload', click: () => wc.reload() },
        { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
      ]);
      const window = liveWindow();
      if (window) menu.popup({ window });
    });
    void wc.loadURL(tab.url).catch(() => undefined); // did-fail-load reports it
    return view;
  }

  function explain(description: string, url: string): string {
    const where = URL.canParse(url) ? new URL(url).host : url;
    if (/CONNECTION_REFUSED/.test(description)) return `Nothing answers at ${where}. If it is your own site, is its server running?`;
    if (/NAME_NOT_RESOLVED/.test(description)) return `There is no site called ${where}, or you are offline.`;
    if (/INTERNET_DISCONNECTED/.test(description)) return 'This computer is offline.';
    if (/CERT_/.test(description)) return `${where} doesn't have a valid certificate, so the connection isn't safe.`;
    return `${where} could not be opened (${description}).`;
  }

  function update(tab: Tab, patch: Partial<Tab>): void {
    Object.assign(tab, patch);
    if (!closing && tabs.includes(tab)) {
      place();
      changed();
    }
  }

  /** Puts the active tab on the reserved spot, and nothing else. An error is told by Smurfy's own page instead. */
  function place(): void {
    const window = liveWindow();
    if (!window) return;
    const tab = tabs.find((t) => t.id === activeId);
    const view = tab && spot && !tab.error ? viewOf(tab) : null;
    if (shown && shown !== view) {
      window.contentView.removeChildView(shown);
      shown = null;
    }
    if (view && spot) {
      if (shown !== view) window.contentView.addChildView(view);
      view.setBounds(spot);
      shown = view;
    }
  }

  function open(address: string): BrowserState {
    const url = toAddress(address);
    if (!url) throw new UserError('That is not a web address. Try localhost:3000 or example.com.');
    if (tabs.length >= MAX_TABS) throw new UserError(`${MAX_TABS} tabs are open. Close one first.`);
    const tab: Tab = { id: randomUUID(), title: '', url, loading: true, error: null, view: null };
    tabs.push(tab);
    activeId = tab.id;
    place();
    changed();
    return state();
  }

  function drop(tab: Tab): void {
    if (shown && shown === tab.view) {
      liveWindow()?.contentView.removeChildView(shown);
      shown = null;
    }
    contentsOf(tab)?.close();
    tab.view = null;
  }

  return {
    /** Whether these are a web page's contents, which have their own rules, rather than Smurfy's. */
    owns: (contents: WebContents) => contents.session === pages,
    state,
    open,
    select(id: string): void {
      activeId = find(id).id;
      place();
      changed();
    },
    close(id: string): void {
      const index = tabs.indexOf(find(id));
      const [tab] = tabs.splice(index, 1);
      if (activeId === id) activeId = (tabs[index] ?? tabs[index - 1])?.id ?? null;
      drop(tab!);
      place();
      changed();
    },
    go(id: string, address: string): void {
      const tab = find(id);
      const url = toAddress(address);
      if (!url) throw new UserError('That is not a web address. Try localhost:3000 or example.com.');
      const existing = contentsOf(tab);
      Object.assign(tab, { url, error: null, loading: true });
      if (existing) void existing.loadURL(url).catch(() => undefined);
      place();
      changed();
    },
    act(id: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'inspect'): void {
      const tab = find(id);
      const wc = contentsOf(tab);
      if (action === 'reload' && tab.error) {
        Object.assign(tab, { error: null, loading: true });
        if (wc) void wc.loadURL(tab.url).catch(() => undefined);
        place();
        changed();
        return;
      }
      if (!wc) return;
      if (action === 'back') wc.navigationHistory.goBack();
      else if (action === 'forward') wc.navigationHistory.goForward();
      else if (action === 'reload') wc.reload();
      else if (action === 'stop') wc.stop();
      else wc.openDevTools({ mode: 'detach' });
    },
    urlOf: (id: string) => find(id).url,
    /** Where the page wants the browser, in window coordinates. null: nowhere right now. */
    setSpot(next: typeof spot): void {
      spot = next;
      place();
    },
    /** The window is going away. */
    destroy(): void {
      closing = true;
      for (const tab of tabs) drop(tab);
    },
  };
}
export type Browser = ReturnType<typeof createBrowser>;
