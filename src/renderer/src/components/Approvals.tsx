// Questions agents are waiting on. Shown in their conversation and on the Agents page.
import { Hand } from 'lucide-react';
import { useState } from 'react';
import type { Approval, ApprovalDecision } from '@shared/types';
import { call } from '@/lib/api';
import { attempt } from '@/stores/app';
import { Button } from './ui';

export function ApprovalCard({ approval: a, onOpen }: { approval: Approval; onOpen?: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  async function answer(decision: ApprovalDecision) {
    setBusy(true);
    await attempt(() => call('approvals.answer', { id: a.id, decision, note }));
    setBusy(false);
  }

  return (
    <section aria-label={a.question} className="rounded-[var(--radius-panel)] border border-attention/50 bg-raised px-4 py-3.5">
      <h3 className="flex items-center gap-2 font-semibold wrap-anywhere">
        <Hand size={15} className="flex-none text-attention" />
        {a.question}
      </h3>
      {onOpen && (
        <button type="button" onClick={onOpen} className="mt-0.5 text-small text-muted hover:text-text hover:underline">
          {a.conversationTitle}
        </button>
      )}
      {a.detail && (
        <pre className="selectable mt-2.5 max-h-72 overflow-y-auto rounded-[var(--radius-control)] bg-sunken px-3 py-2 font-mono text-small leading-5 wrap-anywhere whitespace-pre-wrap">{a.detail}</pre>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer('allow')}>
          {a.kind === 'task' ? 'Start it' : 'Allow once'}
        </Button>
        {a.canRemember && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void answer('always')}
            title={a.tool === 'WebFetch' ? 'For this site, in this conversation, until Smurfy closes' : 'For exactly this command, in this conversation, until Smurfy closes'}
          >
            {a.tool === 'WebFetch' ? 'Allow this site every time' : 'Allow this command every time'}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer('deny')}>
          Refuse
        </Button>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && note.trim()) void answer('deny');
          }}
          placeholder="Say why, or what to do instead"
          aria-label="Reason for refusing"
          className="h-7 min-w-40 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-2 text-small outline-none placeholder:text-faint focus:border-accent"
        />
      </div>
    </section>
  );
}
