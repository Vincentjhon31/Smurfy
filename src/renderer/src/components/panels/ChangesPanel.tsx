// What changed in a project since the last commit: look at it, stage it, commit it.
import { ArrowLeft, GitBranch, Minus, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GitChange, GitChangeKind, GitChanges, WorkTarget } from '@shared/types';
import { call, on } from '@/lib/api';
import { parseDiff } from '@/lib/diff';
import { plural } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { Button, IconButton } from '@/components/ui';

const CHECK_EVERY_MS = 8000;
const MAX_LINES = 4000;
const marks: Record<GitChangeKind, { letter: string; color: string }> = {
  new: { letter: 'N', color: 'text-success' },
  changed: { letter: 'C', color: 'text-accent-strong' },
  deleted: { letter: 'D', color: 'text-danger' },
  renamed: { letter: 'R', color: 'text-accent-strong' },
  conflict: { letter: '!', color: 'text-attention' },
};

interface Shown {
  path: string;
  staged: boolean;
}

export function ChangesPanel({ target, wide = false }: { target: WorkTarget; wide?: boolean }) {
  const [changes, setChanges] = useState<GitChanges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { projectId, copyOf } = target;
  const key = `${projectId}:${copyOf}`;

  const load = useCallback(() => {
    call('git.changes', { target: { projectId, copyOf } }).then(
      (c) => {
        setChanges(c);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  }, [projectId, copyOf]);

  useEffect(() => {
    setChanges(null);
    setShown(null);
    load();
    const timer = setInterval(() => document.hasFocus() && load(), CHECK_EVERY_MS);
    window.addEventListener('focus', load);
    const stop = on('run.message', (m) => void (m.meta.changes && load()));
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
      stop();
    };
  }, [key, load]);

  async function act(action: () => Promise<GitChanges>): Promise<boolean> {
    setBusy(true);
    const result = await attempt(action);
    setBusy(false);
    if (result) setChanges(result);
    return result !== undefined;
  }

  if (error) return <p className="p-4 text-small text-danger">{error}</p>;
  if (!changes) return null;
  if (!changes.isRepo) return <p className="p-4 text-small text-muted">This project isn't a git repository, so there is nothing to compare with. Run “git init” in a terminal to start one.</p>;

  const staged = changes.files.filter((f) => f.staged);
  const unstaged = changes.files.filter((f) => f.unstaged);

  async function commit() {
    if (await act(() => call('git.commit', { target, message }))) {
      useApp.getState().toast(`Committed “${message.trim().split('\n')[0]}”`);
      setMessage('');
      setShown(null);
    }
  }

  const list = (
    <div className="flex h-full flex-col">
      <div className="flex flex-none items-center gap-2 px-3 py-2 text-small text-muted">
        <GitBranch size={13} className="flex-none" />
        <span className="min-w-0 flex-1 truncate">
          {changes.branch}
          {(changes.ahead > 0 || changes.behind > 0) && <span className="text-faint"> {[changes.ahead > 0 && `${changes.ahead} ahead`, changes.behind > 0 && `${changes.behind} behind`].filter(Boolean).join(', ')}</span>}
        </span>
        <IconButton label="Check again" size="sm" onClick={load}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {changes.files.length === 0 && <p className="px-3 py-2 text-small text-muted">No changes since the last commit.</p>}
        {unstaged.length > 0 && (
          <Group title={`Changes (${unstaged.length})`} action="Stage all" icon={<Plus size={13} />} disabled={busy} onAll={() => void act(() => call('git.stage', { target, paths: null }))}>
            {unstaged.map((f) => (
              <Row key={f.path} f={f} kind={f.unstaged!} shown={shown?.path === f.path && !shown.staged} onShow={() => setShown({ path: f.path, staged: false })} action={`Stage ${f.path}`} icon={<Plus size={13} />} disabled={busy} onAct={() => void act(() => call('git.stage', { target, paths: [f.path] }))} />
            ))}
          </Group>
        )}
        {staged.length > 0 && (
          <Group title={`Staged (${staged.length})`} action="Unstage all" icon={<Minus size={13} />} disabled={busy} onAll={() => void act(() => call('git.unstage', { target, paths: null }))}>
            {staged.map((f) => (
              <Row key={f.path} f={f} kind={f.staged!} shown={shown?.path === f.path && shown.staged} onShow={() => setShown({ path: f.path, staged: true })} action={`Unstage ${f.path}`} icon={<Minus size={13} />} disabled={busy} onAct={() => void act(() => call('git.unstage', { target, paths: [f.path] }))} />
            ))}
          </Group>
        )}
      </div>
      {staged.length > 0 && (
        <div className="flex flex-none flex-col gap-2 border-t border-line p-3">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && message.trim() && !busy) void commit();
            }}
            rows={2}
            aria-label="Commit message"
            placeholder="What changed, and why"
            className="w-full resize-none rounded-[var(--radius-control)] border border-line bg-raised px-2.5 py-2 text-small outline-none placeholder:text-faint focus:border-accent"
          />
          <Button size="sm" variant="primary" disabled={busy || !message.trim()} onClick={() => void commit()} title="Ctrl Enter">
            Commit {plural(staged.length, 'file')}
          </Button>
        </div>
      )}
    </div>
  );
  const view = shown && <DiffView key={`${shown.path}:${shown.staged}`} target={target} shown={shown} version={changes} onBack={wide ? undefined : () => setShown(null)} />;

  if (wide) {
    return (
      <div className="flex h-full">
        <div className="w-80 flex-none border-r border-line">{list}</div>
        <div className="min-w-0 flex-1">{view ?? <p className="p-6 text-muted">Choose a file to see what changed in it.</p>}</div>
      </div>
    );
  }
  return view ?? list;
}

function Group({ title, action, icon, disabled, onAll, children }: { title: string; action: string; icon: React.ReactNode; disabled: boolean; onAll: () => void; children: React.ReactNode }) {
  return (
    <section className="mt-1" aria-label={title}>
      <header className="flex h-7 items-center justify-between pr-2 pl-3">
        <h3 className="text-caption font-semibold text-faint">{title}</h3>
        <IconButton label={action} size="sm" disabled={disabled} onClick={onAll}>
          {icon}
        </IconButton>
      </header>
      <ul>{children}</ul>
    </section>
  );
}

function Row({ f, kind, shown, onShow, action, icon, disabled, onAct }: { f: GitChange; kind: GitChangeKind; shown: boolean; onShow: () => void; action: string; icon: React.ReactNode; disabled: boolean; onAct: () => void }) {
  const at = f.path.lastIndexOf('/');
  const { letter, color } = marks[kind];
  return (
    <li className={`group flex items-center pr-2 hover:bg-hover ${shown ? 'bg-selected' : ''}`}>
      <button type="button" onClick={onShow} title={f.from ? `${f.from} is now ${f.path}` : f.path} className="flex h-7 min-w-0 flex-1 items-center gap-2 pl-3 text-left text-small">
        <span className={`w-3 flex-none text-center font-mono font-semibold ${color}`} title={kind}>
          {letter}
        </span>
        <span className={`flex-none truncate ${kind === 'deleted' ? 'line-through' : ''}`}>{f.path.slice(at + 1)}</span>
        <span className="min-w-0 truncate text-caption text-faint">{at > 0 ? f.path.slice(0, at) : ''}</span>
      </button>
      <IconButton label={action} size="sm" disabled={disabled} onClick={onAct} className="opacity-60 group-hover:opacity-100">
        {icon}
      </IconButton>
    </li>
  );
}

function DiffView({ target, shown, version, onBack }: { target: WorkTarget; shown: Shown; version: unknown; onBack?: () => void }) {
  const [diff, setDiff] = useState<{ text: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call('git.diff', { target, ...shown }).then(
      (d) => live && (setDiff((old) => (old?.text === d.text ? old : d)), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [target.projectId, target.copyOf, shown, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = useMemo(() => parseDiff(diff?.text ?? ''), [diff]);

  return (
    <section aria-label={`Changes in ${shown.path}`} className="flex h-full flex-col">
      <header className="flex h-9 flex-none items-center gap-1.5 border-b border-line px-2">
        {onBack && (
          <IconButton label="Back to the changes" size="sm" onClick={onBack}>
            <ArrowLeft size={14} />
          </IconButton>
        )}
        <h3 className="min-w-0 flex-1 truncate text-left font-mono text-small" title={shown.path} dir="rtl">
          <bdi>{shown.path}</bdi>
        </h3>
        {shown.staged && <span className="text-caption text-faint">staged</span>}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {error && <p className="p-4 text-small text-danger">{error}</p>}
        {diff && lines.length === 0 && <p className="p-4 text-small text-muted">Nothing to compare: the file is empty, or only its name or permissions changed.</p>}
        <div className="min-w-fit py-1 font-mono text-small leading-[19px]">
          {lines.slice(0, MAX_LINES).map((l, i) =>
            l.kind === 'gap' ? (
              <div key={i} className={`truncate bg-sunken px-3 py-0.5 text-caption text-faint ${i > 0 ? 'mt-2' : ''}`}>
                {l.text || '…'}
              </div>
            ) : l.kind === 'note' ? (
              <div key={i} className="px-3 text-caption text-faint">
                {l.text}
              </div>
            ) : (
              <div key={i} data-diff={l.kind} className={`flex ${l.kind === 'add' ? 'bg-[color-mix(in_srgb,var(--success)_16%,transparent)]' : l.kind === 'remove' ? 'bg-[color-mix(in_srgb,var(--danger)_14%,transparent)]' : ''}`}>
                <span aria-hidden="true" className="w-10 flex-none pr-2 text-right text-caption leading-[19px] text-faint select-none">
                  {l.newLine ?? l.oldLine}
                </span>
                <span aria-hidden="true" className="w-4 flex-none text-faint select-none">
                  {l.kind === 'add' ? '+' : l.kind === 'remove' ? '−' : ''}
                </span>
                <span className="selectable pr-4 whitespace-pre">{l.text || ' '}</span>
              </div>
            ),
          )}
        </div>
        {(diff?.truncated || lines.length > MAX_LINES) && <p className="border-t border-line p-3 text-small text-muted">This comparison is very long, so only its start is shown.</p>}
      </div>
    </section>
  );
}
