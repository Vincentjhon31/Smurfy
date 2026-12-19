import { MessageSquarePlus, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Conversation, ConversationScope } from '@shared/types';
import { call } from '@/lib/api';
import { attempt, useApp } from '@/stores/app';
import { Button, EmptyState } from '@/components/ui';
import { ConversationList } from './ConversationList';

const headings: Record<ConversationScope['kind'], { title: string; empty: string }> = {
  all: { title: 'Conversations', empty: 'No conversations yet.' },
  unassigned: { title: 'Not in a project', empty: 'Every conversation belongs to a project.' },
  trash: { title: 'Trash', empty: 'Trash is empty.' },
  project: { title: 'Conversations', empty: 'No conversations in this project yet.' },
};

export function ConversationsPage({ scope }: { scope: ConversationScope }) {
  const version = useApp((s) => s.version);
  const { navigate, refresh } = useApp.getState();
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    setItems(null);
  }, [scope.kind]);

  useEffect(() => {
    void call('conversations.list', { scope }).then(setItems, () => setItems([]));
  }, [JSON.stringify(scope), version]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!items || !f) return items;
    return items.filter((c) => c.title.toLowerCase().includes(f) || (c.projectName ?? '').toLowerCase().includes(f));
  }, [items, filter]);

  const heading = headings[scope.kind];

  async function newConversation() {
    const c = await attempt(() => call('conversations.create', { projectId: null }));
    if (c) {
      await refresh();
      navigate({ name: 'conversation', id: c.id });
    }
  }

  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-16">
      <header className="flex items-center gap-3">
        <h1 className="flex-1 text-display font-semibold tracking-[-0.015em]">{heading.title}</h1>
        {scope.kind !== 'trash' && (
          <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={newConversation}>
            New conversation
          </Button>
        )}
      </header>
      {scope.kind === 'trash' && (
        <p className="mt-1.5 text-muted">Deleted conversations stay here for 30 days, then they are removed for good.</p>
      )}

      {items && items.length > 0 && (
        <label className="mt-6 flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-raised px-2.5 focus-within:border-accent">
          <Search size={14} className="text-faint" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by name or project. Ctrl K searches message text too."
            aria-label="Filter conversations"
            className="flex-1 bg-transparent outline-none placeholder:text-faint"
          />
        </label>
      )}

      <div className="mt-4">
        {shown === null ? (
          <p className="text-muted">Loading…</p>
        ) : shown.length === 0 ? (
          <EmptyState title={filter ? `Nothing matches “${filter.trim()}”` : heading.empty} />
        ) : (
          <ConversationList items={shown} />
        )}
      </div>
    </div>
  );
}
