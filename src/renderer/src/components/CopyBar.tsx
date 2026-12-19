// The bar of a conversation that works in its own copy of the project: what changed there, and what to do with it.
import { ChevronRight, GitBranch } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Conversation, CopyStatus } from '@shared/types';
import { call } from '@/lib/api';
import { plural } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { Button } from './ui';

export function CopyBar({ conversation: c, working, onChanged }: { conversation: Conversation; working: boolean; onChanged: () => void }) {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, toast } = useApp.getState();

  // Looked at again after each reply, and after changes were brought in.
  useEffect(() => {
    let live = true;
    call('conversations.copyStatus', { id: c.id })
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [c.id, c.copyBase, c.updatedAt, working]);

  const rows = status
    ? [...status.added.map((f) => [f, 'new'] as const), ...status.modified.map((f) => [f, ''] as const), ...status.deleted.map((f) => [f, 'deleted'] as const)]
    : [];

  async function bringIn() {
    const ok = await confirm({
      title: `Bring ${plural(rows.length, 'changed file')} in?`,
      body: 'They appear in the project folder as ordinary changes that are not committed, beside your own. If any of them doesn’t fit, nothing is changed.',
      confirmLabel: 'Bring in',
    });
    if (!ok) return;
    setBusy(true);
    const done = await attempt(() => call('conversations.bringInCopy', { id: c.id }));
    setBusy(false);
    if (done) {
      toast(`Brought in ${plural(done.files, 'file')}`);
      onChanged();
    }
  }

  async function discard() {
    const ok = await confirm({
      title: 'Discard this copy?',
      body:
        rows.length > 0
          ? `${plural(rows.length, 'changed file')} that you haven't brought in will be lost. The conversation then works in the project folder.`
          : 'Everything in it is already in the project. The conversation then works in the project folder.',
      confirmLabel: 'Discard copy',
      danger: rows.length > 0,
    });
    if (!ok) return;
    setBusy(true);
    if (await attempt(() => call('conversations.discardCopy', { id: c.id }))) onChanged();
    setBusy(false);
  }

  return (
    <details className="group/copy flex-none border-b border-line bg-sunken px-5 py-2 text-small text-muted">
      <summary className="flex cursor-default list-none items-center gap-2">
        <ChevronRight size={13} className="flex-none transition-transform group-open/copy:rotate-90" />
        <GitBranch size={13} className="flex-none" />
        <span className="min-w-0 flex-1 truncate" title={status?.folder}>
          Works in its own copy. {status === null ? '' : rows.length === 0 ? 'Nothing new to bring in.' : `${plural(rows.length, 'changed file')} to bring in.`}
        </span>
        <Button
          size="sm"
          disabled={working || busy || rows.length === 0}
          onClick={(e) => {
            e.preventDefault(); // don't fold the list
            void bringIn();
          }}
        >
          Bring in changes
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={working || busy}
          onClick={(e) => {
            e.preventDefault();
            void discard();
          }}
        >
          Discard copy
        </Button>
      </summary>
      <div className="mt-2 ml-5 max-h-52 overflow-y-auto pb-1">
        {status && <p className="selectable mb-1 font-mono text-caption">{status.branch}</p>}
        <ul className="font-mono text-caption leading-5">
          {rows.slice(0, 200).map(([file, note]) => (
            <li key={file} className="truncate">
              {file} {note && <span className="text-faint">{note}</span>}
            </li>
          ))}
        </ul>
        {rows.length > 200 && <p>and {rows.length - 200} more</p>}
      </div>
    </details>
  );
}
