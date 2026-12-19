// A list of conversation rows with a menu on each. Used by the conversations page and project pages.
// Tick several, or Ctrl-click and Shift-click them, to move, delete or restore them together.
import { ArchiveRestore, FolderInput, MoreHorizontal, Pin, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { Conversation } from '@shared/types';
import { call } from '@/lib/api';
import { fullTime, plural, relativeTime } from '@/lib/format';
import { conversationMenu } from '@/lib/menus';
import { useMore } from '@/lib/useMore';
import { useApp } from '@/stores/app';
import { showContextMenu } from '@/components/ContextMenu';
import { Button, IconButton, Lamp, lampFor, Menu, Tag, type MenuEntry } from '@/components/ui';

export function ConversationList({ items, showProject = true }: { items: Conversation[]; showProject?: boolean }) {
  const { count, end } = useMore(items.length, 60);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  // What is gone from the list can't stay selected.
  useEffect(() => setSelected((s) => new Set([...s].filter((id) => items.some((c) => c.id === id)))), [items]);
  const picked = items.filter((c) => selected.has(c.id));
  const inTrash = items.some((c) => c.deletedAt !== null);

  function pick(c: Conversation, e: MouseEvent | null) {
    setSelected((before) => {
      const next = new Set(before);
      if (e?.shiftKey && anchor.current) {
        const ends = [items.findIndex((x) => x.id === anchor.current), items.findIndex((x) => x.id === c.id)];
        for (const x of items.slice(Math.min(...ends), Math.max(...ends) + 1)) next.add(x.id);
      } else if (next.has(c.id)) next.delete(c.id);
      else next.add(c.id);
      return next;
    });
    if (!e?.shiftKey) anchor.current = c.id;
  }

  /** The same action for each, one after the other. Says how many it did, and why the others failed. */
  async function forEach(action: (c: Conversation) => Promise<unknown>, done: (n: number) => string, undo?: (list: Conversation[]) => Promise<void>) {
    const { refresh, toast } = useApp.getState();
    const worked: Conversation[] = [];
    let problem: string | null = null;
    for (const c of picked) {
      try {
        await action(c);
        worked.push(c);
      } catch (error) {
        problem ??= (error as Error).message;
      }
    }
    setSelected(new Set());
    await refresh();
    if (worked.length > 0) toast(done(worked.length), undo ? { action: { label: 'Undo', run: () => undo(worked) } } : {});
    if (problem) toast(`${plural(picked.length - worked.length, 'conversation')} couldn't: ${problem}`, { tone: 'error' });
  }

  async function moveAll() {
    const { choose, projects } = useApp.getState();
    const target = await choose(`Move ${plural(picked.length, 'conversation')} to`, [{ id: 'none', label: 'Not in a project' }, ...projects.map((p) => ({ id: p.id, label: p.name, detail: p.rootPath }))]);
    if (!target) return;
    const projectId = target === 'none' ? null : target;
    await forEach((c) => call('conversations.move', { id: c.id, projectId }), (n) => `Moved ${plural(n, 'conversation')}`);
  }

  async function purgeAll() {
    const ok = await useApp.getState().confirm({
      title: `Delete ${plural(picked.length, 'conversation')} permanently?`,
      body: "Their messages are deleted for good, and so are separate copies of a project with changes you haven't brought in. This can't be undone.",
      confirmLabel: 'Delete permanently',
      danger: true,
    });
    if (ok) await forEach((c) => call('conversations.purge', { id: c.id }), (n) => `Deleted ${plural(n, 'conversation')} permanently`);
  }

  const restore = async (list: Conversation[]) => {
    for (const c of list) await call('conversations.restore', { id: c.id }).catch(() => undefined);
    await useApp.getState().refresh();
  };

  return (
    <div>
      {picked.length > 0 && (
        <div role="toolbar" aria-label="Selected conversations" className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius-panel)] border border-line bg-raised px-3 py-2 shadow-float">
          <span className="font-medium">{plural(picked.length, 'conversation')} selected</span>
          {picked.length < items.length && (
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(items.map((c) => c.id)))}>
              Select all {items.length}
            </Button>
          )}
          <span className="flex-1" />
          {inTrash ? (
            <>
              <Button size="sm" icon={<ArchiveRestore size={13} />} onClick={() => void forEach((c) => call('conversations.restore', { id: c.id }), (n) => `Restored ${plural(n, 'conversation')}`)}>
                Restore
              </Button>
              <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => void purgeAll()}>
                Delete permanently…
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" icon={<FolderInput size={13} />} onClick={() => void moveAll()}>
                Move to project…
              </Button>
              <Button size="sm" icon={<Trash2 size={13} />} onClick={() => void forEach((c) => call('conversations.trash', { id: c.id }), (n) => `Deleted ${plural(n, 'conversation')}`, restore)}>
                Delete
              </Button>
            </>
          )}
          <IconButton label="Clear the selection" size="sm" onClick={() => setSelected(new Set())}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-panel)] border border-line bg-raised">
        {items.slice(0, count).map((c) => (
          <ConversationRow key={c.id} c={c} showProject={showProject} selected={selected.has(c.id)} selecting={picked.length > 0} onPick={(e) => pick(c, e)} />
        ))}
        {end}
      </ul>
    </div>
  );
}

function ConversationRow({ c, showProject, selected, selecting, onPick }: { c: Conversation; showProject: boolean; selected: boolean; selecting: boolean; onPick: (e: MouseEvent | null) => void }) {
  const navigate = useApp((s) => s.navigate);
  const inTrash = c.deletedAt !== null;
  const items: MenuEntry[] = conversationMenu(c);

  return (
    <li className={`group flex items-center gap-3 px-3 ${selected ? 'bg-selected' : 'hover:bg-hover'}`} onContextMenu={(e) => showContextMenu(e, items)}>
      <span className="relative flex size-4 flex-none items-center justify-center">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => undefined}
          onClick={(e) => onPick(e)}
          aria-label={`Select ${c.title}`}
          className={`absolute inset-0 size-4 cursor-default accent-[var(--accent)] ${selected || selecting ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}
        />
        {!selected && !selecting && (
          <span className="pointer-events-none group-hover:opacity-0">
            <Lamp state={lampFor(c)} />
          </span>
        )}
      </span>
      <button
        type="button"
        disabled={inTrash && !selecting}
        onClick={(e) => (e.ctrlKey || e.shiftKey || selecting ? onPick(e) : navigate({ name: 'conversation', id: c.id }))}
        className="flex min-w-0 flex-1 flex-col py-2.5 text-left disabled:cursor-default"
      >
        <span className="flex items-center gap-2">
          <span className="truncate font-medium text-text">{c.title}</span>
          {c.pinned && <Pin size={12} className="flex-none text-faint" aria-label="Pinned" />}
          {showProject && c.projectName && <Tag>{c.projectName}</Tag>}
        </span>
        <span className="truncate text-small text-muted">{c.lastMessagePreview ?? 'No messages yet'}</span>
      </button>
      <span className="flex-none text-right text-caption text-faint" title={fullTime(inTrash ? c.deletedAt! : c.updatedAt)}>
        {inTrash ? `Deleted ${relativeTime(c.deletedAt!)}` : relativeTime(c.updatedAt)}
        <br />
        {plural(c.messageCount, 'message')}
      </span>
      <Menu
        items={items}
        trigger={(toggle) => (
          <IconButton label={`Actions for ${c.title}`} size="sm" onClick={toggle} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100">
            <MoreHorizontal size={15} />
          </IconButton>
        )}
      />
    </li>
  );
}
