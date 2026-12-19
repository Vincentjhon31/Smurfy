// The right-click menu. One at a time, opened where the pointer is, with the same items and keys as the menu buttons.
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { useApp } from '@/stores/app';
import { Floating, MenuItems, type MenuEntry } from './ui';

interface Open {
  x: number;
  y: number;
  items: MenuEntry[];
  /** A new menu each time, even at the same spot. */
  seq: number;
}

const useContextMenu = create<{ open: Open | null }>(() => ({ open: null }));
let seq = 0;
/** What was right-clicked. It is outlined while its menu is open, so it is clear what the menu is about. */
let about: Element | null = null;
useContextMenu.subscribe(({ open }) => {
  if (open) return;
  about?.removeAttribute('data-menu-open');
  about = null;
});

/**
 * Opens the right-click menu for `items`. Nothing opens for an empty list. In a text box, or on text selected there,
 * the usual menu with Cut, Copy and Paste opens instead.
 */
export function showContextMenu(e: { clientX: number; clientY: number; target: EventTarget | null; currentTarget: EventTarget | null; preventDefault(): void; stopPropagation(): void }, items: MenuEntry[]): void {
  if (aboutText(e.target)) {
    e.stopPropagation();
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  const shown = items.filter((item, i) => item !== 'separator' || (i > 0 && items[i - 1] !== 'separator' && i < items.length - 1));
  useContextMenu.setState({ open: null });
  if (shown.length === 0) return;
  if (e.currentTarget instanceof Element && !e.currentTarget.classList.contains('react-flow__pane')) {
    about = e.currentTarget;
    about.setAttribute('data-menu-open', '');
  }
  useContextMenu.setState({ open: { x: e.clientX, y: e.clientY, items: shown, seq: ++seq } });
}

export const closeContextMenu = () => useContextMenu.setState({ open: null });

function aboutText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, [contenteditable="true"], .xterm')) return true;
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.toString().trim() !== '' && target.contains(selection.anchorNode);
}

export function ContextMenuHost() {
  const open = useContextMenu((s) => s.open);
  const route = useApp((s) => s.route);
  useEffect(closeContextMenu, [route]); // what it was about may be gone
  useEffect(() => {
    window.addEventListener('blur', closeContextMenu);
    return () => window.removeEventListener('blur', closeContextMenu);
  }, []);
  if (!open) return null;
  return <Menu key={open.seq} open={open} />;
}

function Menu({ open }: { open: Open }) {
  // An empty box where the pointer was, for the menu to open from, as from a button.
  const spot = useRef<HTMLDivElement>(null);
  const wide = open.items.some((i) => i !== 'separator' && i.detail);
  return (
    <>
      <div ref={spot} aria-hidden="true" className="pointer-events-none fixed size-0" style={{ left: open.x, top: open.y - 4 }} />
      <div onContextMenu={(e) => e.preventDefault()}>
        <Floating anchor={spot} onClose={closeContextMenu} role="menu" align="start" side="bottom" className={`p-1 ${wide ? 'w-80' : 'min-w-52'}`}>
          <MenuItems items={open.items} onChosen={closeContextMenu} />
        </Floating>
      </div>
    </>
  );
}
