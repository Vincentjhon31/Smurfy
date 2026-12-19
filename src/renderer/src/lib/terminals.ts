// Terminal displays. Each lives as long as its terminal, whichever panel shows it, so switching panels loses nothing.
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import { isLocalHost } from '@shared/address';
import { call, on } from './api';
import { localLink } from './localLink';

interface Display {
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  opened: boolean;
  /** Everything up to here has been written to the display. null: the kept output is still being fetched. */
  end: number | null;
  early: { offset: number; data: string }[];
}

const displays = new Map<string, Display>();

// Colored text: the library writes style="color:…" on its spans, which the content policy ignores when it is an attribute.
// The same text through the element's own `style` object is allowed, as that takes a script of ours and can't come from markup.
HTMLSpanElement.prototype.setAttribute = function (name: string, value: string) {
  if (name === 'style') this.style.cssText = value;
  else Element.prototype.setAttribute.call(this, name, value);
};

/** An element that takes the place of a <style> element: what is written into it goes into a style sheet made from script. */
function makeStyle(): HTMLElement {
  const element = document.createElement('template');
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  Object.defineProperty(element, 'textContent', { set: (css: string) => sheet.replaceSync(css), get: () => '' });
  element.remove = () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    Element.prototype.remove.call(element);
  };
  return element;
}

/** The library also adds <style> elements while it opens, which the policy refuses too. Just for that moment it gets the above. */
function openDisplay(term: Terminal, element: HTMLElement): void {
  document.createElement = ((name: string) => (name === 'style' ? makeStyle() : Document.prototype.createElement.call(document, name))) as typeof document.createElement;
  try {
    term.open(element);
  } finally {
    delete (document as Partial<Document>).createElement; // the normal one again
  }
}

/** Colors that suit Smurfy's own, readable on both themes. */
function theme(): ITheme {
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark
    ? { background: '#19181f', foreground: '#eae8f0', cursor: '#a47bff', cursorAccent: '#19181f', selectionBackground: '#5a4a8a80', black: '#3d3948', red: '#e8675e', green: '#62bf88', yellow: '#f0a04b', blue: '#6ea8ff', magenta: '#c3a7ff', cyan: '#5cc7cf', white: '#d6d3de', brightBlack: '#8d88a0', brightRed: '#ff8a80', brightGreen: '#86dba8', brightYellow: '#ffc27a', brightBlue: '#9cc4ff', brightMagenta: '#dcc9ff', brightCyan: '#8fe3ea', brightWhite: '#ffffff' }
    : { background: '#f9f8fc', foreground: '#1b1825', cursor: '#6a2be0', cursorAccent: '#f9f8fc', selectionBackground: '#6a2be033', black: '#1b1825', red: '#b3261e', green: '#1f6b40', yellow: '#8a4b00', blue: '#1f57c3', magenta: '#6a2be0', cyan: '#0b6a73', white: '#5c576a', brightBlack: '#6f6a7e', brightRed: '#c9362d', brightGreen: '#2c7a4d', brightYellow: '#a35a00', brightBlue: '#2f6be0', brightMagenta: '#7d43ee', brightCyan: '#0f7f8a', brightWhite: '#3a3646' };
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => displays.forEach((d) => (d.term.options.theme = theme())));

const drawn = (id: string, count: number) => void call('terminals.drawn', { id, count }).catch(() => undefined);

function show(id: string, d: Display, { offset, data }: { offset: number; data: string }): void {
  const fresh = data.slice(Math.max(0, d.end! - offset)); // part of it may have come with the kept output
  d.end = Math.max(d.end!, offset + data.length);
  d.term.write(fresh, () => drawn(id, data.length));
}

on('terminal.data', ({ id, offset, data }) => {
  const d = displays.get(id);
  if (!d) drawn(id, data.length); // nobody is watching; it is kept and shown later
  else if (d.end === null) d.early.push({ offset, data });
  else show(id, d, { offset, data });
});

function create(id: string): Display {
  const term = new Terminal({
    fontFamily: "'Commit Mono', 'Cascadia Mono', Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 8000,
    theme: theme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(
    new WebLinksAddon((event, url) => {
      if (!event.ctrlKey && !event.metaKey) return; // a plain click selects text
      if (URL.canParse(url) && isLocalHost(new URL(url).hostname)) localLink.open(url);
      else window.open(url); // goes to the user's own browser
    }),
  );
  // Copy and paste as everywhere else. Ctrl C without a selection still stops the running program.
  term.attachCustomKeyEventHandler((e) => {
    const key = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey && key === 'c' && (e.shiftKey || term.hasSelection())) return false;
    if (e.ctrlKey && !e.altKey && key === 'v') return false;
    if (e.ctrlKey && e.shiftKey && key === 'b') return false;
    return true;
  });
  term.onData((data) => void call('terminals.write', { id, data }).catch(() => undefined));
  term.onResize(({ cols, rows }) => void call('terminals.resize', { id, cols, rows }).catch(() => undefined));
  const element = document.createElement('div');
  element.style.height = '100%';
  const d: Display = { term, fit, element, opened: false, end: null, early: [] };
  displays.set(id, d);
  void call('terminals.attach', { id }).then(
    ({ data, end }) => {
      term.write(data);
      d.end = end;
      for (const piece of d.early.splice(0)) show(id, d, piece);
    },
    () => undefined,
  );
  return d;
}

/** Puts a terminal's display into `host`, and returns how to take it out again. */
export function mountTerminal(id: string, host: HTMLElement): () => void {
  const d = displays.get(id) ?? create(id);
  host.append(d.element);
  if (!d.opened) {
    openDisplay(d.term, d.element);
    d.opened = true;
  }
  const refit = () => {
    if (host.clientWidth > 40 && host.clientHeight > 30) d.fit.fit();
  };
  refit();
  d.term.focus();
  const observer = new ResizeObserver(refit);
  observer.observe(host);
  return () => {
    observer.disconnect();
    if (d.element.parentElement === host) d.element.remove();
  };
}

export function forgetTerminal(id: string): void {
  displays.get(id)?.term.dispose();
  displays.delete(id);
}
