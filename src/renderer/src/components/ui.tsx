// Small building blocks used everywhere. Kept in one file so the visual language lives in one place.
import { Check } from 'lucide-react';
import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Conversation } from '@shared/types';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-strong',
  secondary: 'bg-raised text-text border border-line hover:border-line-strong hover:bg-hover',
  ghost: 'text-muted hover:text-text hover:bg-hover',
  danger: 'bg-danger text-white hover:opacity-90',
};

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; icon?: ReactNode }
>(function Button({ variant = 'secondary', size = 'md', icon, className = '', children, ...props }, ref) {
  const sizing = size === 'sm' ? 'h-7 px-2 gap-1.5 text-small' : 'h-8 px-3 gap-2 text-body';
  return (
    <button
      ref={ref}
      type="button"
      className={`no-drag inline-flex items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45 ${sizing} ${variants[variant]} ${className}`}
      {...props}
    >
      {icon}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: 'sm' | 'md' }
>(function IconButton({ label, size = 'md', className = '', children, ...props }, ref) {
  const box = size === 'sm' ? 'size-6' : 'size-8';
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={`no-drag inline-flex ${box} items-center justify-center rounded-[var(--radius-control)] text-muted transition-colors hover:bg-hover hover:text-text disabled:opacity-40 ${className}`}
      {...props}
    >
      {children}
    </button>
  );
});

export type LampState = 'off' | 'working' | 'needs-you' | 'failed' | 'done';

export function lampFor({ status, resumeAt }: Pick<Conversation, 'status' | 'resumeAt'>, asking = false): LampState {
  if (asking) return 'needs-you';
  if (status === 'working') return 'working';
  if (status === 'failed' && resumeAt === null) return 'failed'; // one that continues by itself needs nobody
  return 'off';
}

const lampLabels: Record<LampState, string> = {
  off: 'Idle',
  working: 'Working',
  'needs-you': 'Needs you',
  failed: 'Failed',
  done: 'Done',
};

export function Lamp({ state }: { state: LampState }) {
  return <span className="lamp" data-state={state} role="img" aria-label={lampLabels[state]} title={lampLabels[state]} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="whitespace-nowrap rounded-[var(--radius-tag)] border border-line bg-surface px-1.5 font-mono text-caption text-faint">
      {children}
    </kbd>
  );
}

export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'attention' | 'danger' }) {
  const tones = {
    neutral: 'bg-sunken text-muted',
    accent: 'bg-accent-soft text-accent-strong',
    attention: 'bg-attention-soft text-attention',
    danger: 'bg-danger-soft text-danger',
  };
  return (
    <span className={`inline-flex h-5 items-center gap-1 rounded-[var(--radius-tag)] px-1.5 text-caption font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Marks the current choice in a menu of options. */
  checked?: boolean;
  detail?: string;
  onSelect: () => void;
}

/** What a menu lists: items, and lines between groups of them. */
export type MenuEntry = MenuItem | 'separator';

const GAP = 4;
const EDGE = 8;

/**
 * Something small that opens next to a button. Closes on outside click, Escape, or the mouse wheel.
 * It is drawn on top of the whole page, so no box the button sits in can cut it off.
 */
export function Floating({
  anchor,
  onClose,
  role,
  label,
  align,
  side,
  className,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  role: 'menu' | 'dialog';
  label?: string;
  align: 'start' | 'end';
  side: 'top' | 'bottom';
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current!;
    /** On the side with room, and always inside the window. */
    const placeIt = () => {
      if (!anchor.current) return;
      const button = anchor.current.getBoundingClientRect();
      const { offsetWidth: width, scrollHeight: height } = el;
      const above = button.top - GAP - EDGE;
      const below = window.innerHeight - button.bottom - GAP - EDGE;
      const up = side === 'top' ? above >= height || above >= below : below < height && above > below;
      const left = align === 'end' ? button.right - width : button.left;
      setPlace({
        left: Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE)),
        ...(up ? { bottom: window.innerHeight - button.top + GAP } : { top: button.bottom + GAP }),
        maxHeight: Math.min(up ? above : below, window.innerHeight * 0.7),
      });
    };
    const inside = (target: EventTarget | null) => el.contains(target as Node);
    const onDown = (e: MouseEvent) => !inside(e.target) && !anchor.current?.contains(e.target as Node) && close.current();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    const onWheel = (e: WheelEvent) => !inside(e.target) && close.current();
    // What the button is in can also scroll by itself, as a canvas does when one of its cards opens. This follows.
    const onScroll = (e: Event) => !inside(e.target) && placeIt();

    placeIt();
    const sizes = new ResizeObserver(placeIt);
    sizes.observe(el);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('wheel', onWheel, { passive: true });
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', placeIt);
    return () => {
      sizes.disconnect();
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', placeIt);
    };
  }, [anchor, align, side]);

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      style={place}
      onMouseDown={(e) => e.stopPropagation()} // what the button sits in, such as a card that can be dragged, is not meant
      onClick={(e) => e.stopPropagation()}
      className={`fixed z-50 overflow-y-auto rounded-[var(--radius-control)] border border-line bg-raised shadow-float ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}

/** A button that opens a small menu. */
export function Menu({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
}: {
  trigger: (open: () => void) => ReactNode;
  items: (MenuItem | 'separator')[];
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className="relative min-w-0">
      {trigger(() => setOpen((o) => !o))}
      {open && (
        <Floating anchor={ref} onClose={() => setOpen(false)} role="menu" align={align} side={side} className={`p-1 ${items.some((i) => i !== 'separator' && i.detail) ? 'w-80' : 'min-w-48'}`}>
          <MenuItems items={items} onChosen={() => setOpen(false)} />
        </Floating>
      )}
    </div>
  );
}

/** The items of a menu, with the arrow keys to move between them. The first one has the focus. */
export function MenuItems({ items, onChosen }: { items: MenuEntry[]; onChosen: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const buttons = () => [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const frame = requestAnimationFrame(() => buttons()[0]?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const all = buttons();
      const next = all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
      all[(next + all.length) % all.length]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <div ref={ref}>
      {items.map((item, i) =>
        item === 'separator' ? (
          <div key={`sep-${i}`} className="my-1 h-px bg-line" />
        ) : (
          <button
            key={`${i}-${item.label}`}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            disabled={item.disabled}
            onClick={() => {
              onChosen();
              item.onSelect();
            }}
            className={`flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-body outline-none hover:bg-hover focus:bg-hover disabled:opacity-40 ${item.danger ? 'text-danger' : 'text-text'}`}
          >
            <span className="flex w-4 flex-none justify-center text-muted">{item.checked ? <Check size={14} className="text-accent" /> : item.icon}</span>
            {item.detail ? (
              <span className="min-w-0 flex-1">
                <span className="block">{item.label}</span>
                <span className="block text-small text-muted">{item.detail}</span>
              </span>
            ) : (
              item.label
            )}
          </button>
        ),
      )}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 py-10">
      {icon && <div className="text-faint">{icon}</div>}
      <h3 className="text-lead font-semibold">{title}</h3>
      {body && <p className="max-w-[52ch] text-muted">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Highlights FTS snippets marked with [[ ]] without using HTML strings. */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(/(\[\[.*?\]\])/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('[[') && part.endsWith(']]') ? (
          <mark key={i} className="hit">
            {part.slice(2, -2)}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
