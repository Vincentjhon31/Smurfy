// The frame around the built-in browser. The web page itself is drawn by the main process, on top of the spot reserved here,
// so it has to step aside whenever something of Smurfy's lies over that spot.
import { ArrowLeft, ArrowRight, Bug, ExternalLink, Globe, Plus, RotateCw, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { create } from 'zustand';
import type { BrowserState, BrowserTab } from '@shared/types';
import { call, on } from '@/lib/api';
import { attempt, useApp } from '@/stores/app';
import { Button, EmptyState, IconButton } from '@/components/ui';

const useBrowser = create<BrowserState & { holders: string[] }>(() => ({ tabs: [], activeId: null, holders: [] }));
on('browser.changed', (state) => useBrowser.setState(state));
on('browser.notice', ({ message }) => useApp.getState().toast(message));

/** Opens an address in a new tab. The caller makes sure a browser panel is visible. */
export const openInBrowser = (address: string) => attempt(() => call('browser.open', { address }));

export function BrowserPanel() {
  const { tabs, activeId, holders } = useBrowser();
  const me = useId();
  const tab = tabs.find((t) => t.id === activeId);
  const holding = holders.at(-1) === me;

  useEffect(() => {
    void call('browser.state').then((s) => useBrowser.setState(s), () => undefined);
    // Only one place can show the page: the one opened last.
    useBrowser.setState((s) => ({ holders: [...s.holders, me] }));
    return () => useBrowser.setState((s) => ({ holders: s.holders.filter((h) => h !== me) }));
  }, [me]);

  return (
    <div className="flex h-full flex-col">
      {tabs.length > 0 && (
        <div className="flex h-9 flex-none items-center gap-0.5 border-b border-line px-1.5">
          <div role="tablist" aria-label="Web pages" className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]">
            {tabs.map((t) => (
              <div key={t.id} className={`flex h-7 max-w-44 flex-none items-center rounded-[var(--radius-control)] pr-0.5 text-small ${t.id === activeId ? 'bg-selected text-text' : 'text-muted hover:bg-hover'}`}>
                <button type="button" role="tab" aria-selected={t.id === activeId} title={t.url} onClick={() => void attempt(() => call('browser.select', { id: t.id }))} className="truncate py-1 pr-1 pl-2">
                  {t.title || hostOf(t.url)}
                </button>
                <button type="button" aria-label={`Close ${t.title || hostOf(t.url)}`} onClick={() => void attempt(() => call('browser.close', { id: t.id }))} className="flex size-5 flex-none items-center justify-center rounded text-faint hover:bg-hover hover:text-text">
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
          <NewTab />
        </div>
      )}
      {tab ? (
        <>
          <Controls key={tab.id} tab={tab} />
          {tab.error ? (
            <div className="px-5">
              <EmptyState title="This page didn't open" body={tab.error} action={<Button onClick={() => void attempt(() => call('browser.act', { id: tab.id, action: 'reload' }))}>Try again</Button>} />
            </div>
          ) : holding ? (
            <Spot />
          ) : (
            <p className="p-5 text-muted">The browser is open in another panel right now.</p>
          )}
        </>
      ) : (
        <div className="px-5">
          <EmptyState icon={<Globe size={22} />} title="See your site here" body="Type an address. A number alone is a port on this computer, so 3000 opens localhost:3000." />
          <AddressForm onGo={(address) => void openInBrowser(address)} initial="" />
        </div>
      )}
    </div>
  );
}

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);

function NewTab() {
  return (
    <IconButton
      label="New tab"
      size="sm"
      onClick={async () => {
        const address = await useApp.getState().prompt({ title: 'New tab', label: 'Address, or a port such as 3000', confirmLabel: 'Open' });
        if (address) void openInBrowser(address);
      }}
    >
      <Plus size={14} />
    </IconButton>
  );
}

function Controls({ tab }: { tab: BrowserTab }) {
  const act = (action: 'back' | 'forward' | 'reload' | 'stop' | 'inspect' | 'external') => void attempt(() => call('browser.act', { id: tab.id, action }));
  return (
    <div className="flex flex-none items-center gap-0.5 border-b border-line px-1.5 py-1">
      <IconButton label="Back" size="sm" disabled={!tab.canGoBack} onClick={() => act('back')}>
        <ArrowLeft size={14} />
      </IconButton>
      <IconButton label="Forward" size="sm" disabled={!tab.canGoForward} onClick={() => act('forward')}>
        <ArrowRight size={14} />
      </IconButton>
      <IconButton label={tab.loading ? 'Stop loading' : 'Reload page'} size="sm" onClick={() => act(tab.loading ? 'stop' : 'reload')}>
        {tab.loading ? <X size={14} /> : <RotateCw size={13} />}
      </IconButton>
      <div className="mx-1 min-w-0 flex-1">
        <AddressForm key={tab.url} initial={tab.url} onGo={(address) => void attempt(() => call('browser.go', { id: tab.id, address }))} />
      </div>
      <IconButton label="Inspect this page" size="sm" onClick={() => act('inspect')}>
        <Bug size={13} />
      </IconButton>
      <IconButton label="Open in your own browser" size="sm" onClick={() => act('external')}>
        <ExternalLink size={13} />
      </IconButton>
    </div>
  );
}

function AddressForm({ initial, onGo }: { initial: string; onGo: (address: string) => void }) {
  const [text, setText] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onGo(text.trim());
  };
  return (
    <form onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.select()}
        aria-label="Address"
        placeholder="localhost:3000"
        spellCheck={false}
        className="h-7 w-full rounded-[var(--radius-control)] border border-line bg-raised px-2 text-small outline-none placeholder:text-faint focus:border-accent"
      />
    </form>
  );
}

/** Tells the main process where the page goes, and takes it away while a menu, dialog or message lies over it. */
function Spot() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let last = '';
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const r = box.current!.getBoundingClientRect();
      const covered =
        document.body.dataset.resizing !== undefined ||
        [...document.querySelectorAll('[role="menu"], [role="dialog"], [data-toast]')].some((el) => {
          const o = el.getBoundingClientRect();
          return el.getAttribute('role') === 'dialog' || (o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top);
        });
      const spot = covered || r.width < 20 || r.height < 20 ? null : { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      const next = JSON.stringify(spot);
      if (next === last) return;
      last = next;
      void call('browser.place', { spot }).catch(() => undefined);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      void call('browser.place', { spot: null }).catch(() => undefined);
    };
  }, []);
  return <div ref={box} data-browser-spot className="min-h-0 flex-1 bg-sunken" />;
}
