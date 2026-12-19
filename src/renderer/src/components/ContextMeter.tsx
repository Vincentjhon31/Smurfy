// How full the model's memory of this conversation is, what fills it, and a way to make room.
import { useEffect, useRef, useState } from 'react';
import type { ContextReport, Conversation } from '@shared/types';
import { call } from '@/lib/api';
import { tokenCount } from '@/lib/format';
import { aiName } from '@/stores/ai';
import { Button, Floating } from './ui';

/** From here on it is worth a look. The AI makes room by itself a little later. */
const NEARLY_FULL = 0.75;

export function ContextMeter({ conversation: c, accountId, working, onCompact }: { conversation: Conversation; accountId: string | undefined; working: boolean; onCompact: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Another account knows nothing of this conversation yet, so the numbers of the last one say nothing about it.
  const known = c.contextUsed !== null && c.contextSize !== null && c.sessionAccountId === accountId;
  const share = known ? Math.min(1, c.contextUsed! / c.contextSize!) : 0;
  const percent = known ? `${share > 0 && share < 0.01 ? '<1' : Math.round(share * 100)}%` : '';

  return (
    <div ref={ref} className="relative flex-none">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={known ? `Context: ${percent} used` : 'Context'}
        title="How much of this conversation the AI's memory holds"
        className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-small tabular-nums hover:bg-hover hover:text-text ${share >= NEARLY_FULL ? 'text-attention' : 'text-muted'}`}
      >
        <svg viewBox="0 0 16 16" className="size-3.5 -rotate-90" aria-hidden>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2.5" pathLength="100" strokeDasharray={`${share * 100} 100`} />
        </svg>
        {percent}
      </button>
      {open && (
        <Floating anchor={ref} onClose={() => setOpen(false)} role="dialog" label="Context" align="end" side="top" className="w-80 p-3.5">
          <h3 className="font-semibold">Context</h3>
          {known ? (
            <Details c={c} share={share} working={working} onCompact={() => (setOpen(false), onCompact())} />
          ) : (
            <p className="mt-1 text-small text-muted">How much of its memory {aiName(c.providerId)} uses for this conversation shows here after its next reply.</p>
          )}
        </Floating>
      )}
    </div>
  );
}

function Details({ c, share, working, onCompact }: { c: Conversation; share: number; working: boolean; onCompact: () => void }) {
  const [report, setReport] = useState<ContextReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ai = aiName(c.providerId);

  useEffect(() => {
    if (working) return;
    let live = true;
    call('conversations.context', { id: c.id }).then(
      (r) => live && setReport(r),
      (e: Error) => live && setProblem(e.message),
    );
    return () => {
      live = false;
    };
  }, [c.id, working]);

  const used = report?.used ?? c.contextUsed!;
  const size = report?.size ?? c.contextSize!;
  const parts = report?.parts.filter((p) => p.kind === 'used' && p.tokens > 0).sort((a, b) => b.tokens - a.tokens) ?? [];
  return (
    <>
      <p className="mt-1 text-small text-muted">
        {tokenCount(used)} of {tokenCount(size)} tokens. When it is nearly full, {ai} summarizes the earlier part by itself.
      </p>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sunken">
        <div className={`h-full ${share >= NEARLY_FULL ? 'bg-attention' : 'bg-accent'}`} style={{ width: `${Math.max(1, (used / size) * 100)}%` }} />
      </div>
      {parts.length > 0 ? (
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-small">
          {parts.map((p) => (
            <div key={p.name} className="contents">
              <dt className="truncate text-muted">{p.name}</dt>
              <dd className="text-right tabular-nums">{tokenCount(p.tokens)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-3 text-small text-muted" role="status">
          {working ? `What fills it can be looked up when ${ai} has finished.` : (problem ?? (report ? 'What fills it shows here after the next reply.' : `Asking ${ai} what fills it. This takes a few seconds and uses nothing of your plan.`))}
        </p>
      )}
      <div className="mt-3 border-t border-line pt-3">
        <Button size="sm" disabled={working} onClick={onCompact}>
          Compact now
        </Button>
        <p className="mt-2 text-small text-muted">{ai} then remembers a summary instead of every message. You still see everything here. This uses some of your plan.</p>
      </div>
    </>
  );
}
