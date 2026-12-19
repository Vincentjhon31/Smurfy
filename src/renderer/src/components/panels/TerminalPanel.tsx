import '@xterm/xterm/css/xterm.css';
import { ChevronDown, Plus, SquareTerminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import type { ShellId, TerminalInfo, WorkTarget } from '@shared/types';
import { call, on } from '@/lib/api';
import { forgetTerminal, mountTerminal } from '@/lib/terminals';
import { attempt, useApp } from '@/stores/app';
import { Button, EmptyState, IconButton, Menu } from '@/components/ui';

// Shared by every place that shows terminals.
const useTerminals = create<{ list: TerminalInfo[]; shells: { id: ShellId; name: string }[]; active: string | null }>(() => ({ list: [], shells: [], active: null }));
const load = () => call('terminals.list').then((list) => useTerminals.setState({ list }), () => undefined);
on('terminals.changed', () => void load());

export function TerminalPanel({ target }: { target: WorkTarget | null }) {
  const { list, shells, active } = useTerminals();
  const projects = useApp((s) => s.projects);
  const shown = list.find((t) => t.id === active) ?? list.at(-1);

  useEffect(() => {
    void load();
    void call('terminals.shells').then((s) => useTerminals.setState({ shells: s }), () => undefined);
  }, []);

  async function open(shell: ShellId | null) {
    const t = await attempt(() => call('terminals.create', { target, shell, cols: 80, rows: 24 }));
    if (!t) return;
    useTerminals.setState({ active: t.id });
    await load();
  }
  async function close(t: TerminalInfo) {
    if (await call('terminals.isBusy', { id: t.id }).catch(() => false)) {
      const ok = await useApp.getState().confirm({ title: 'Close this terminal?', body: 'A program started here is still running. If it uses this terminal, as a dev server does, it ends too.', confirmLabel: 'Close terminal', danger: true });
      if (!ok) return;
    }
    await attempt(() => call('terminals.close', { id: t.id }));
    forgetTerminal(t.id);
    await load();
  }

  if (list.length === 0) {
    return (
      <div className="px-4">
        <EmptyState
          icon={<SquareTerminal size={22} />}
          title="No terminal is open"
          body={target ? 'It starts in this project’s folder, and keeps running while you work elsewhere in Smurfy.' : 'It starts in your home folder. Open a project first to start in its folder.'}
          action={
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => void open(null)}>
              New terminal
            </Button>
          }
        />
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 flex-none items-center gap-0.5 border-b border-line px-1.5">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {list.map((t) => {
            const place = projects.find((p) => p.id === t.projectId)?.name ?? 'Home';
            return (
              <div key={t.id} className={`group flex h-7 max-w-44 flex-none items-center rounded-[var(--radius-control)] pr-0.5 text-small ${t.id === shown?.id ? 'bg-selected text-text' : 'text-muted hover:bg-hover'}`}>
                <button type="button" role="tab" aria-selected={t.id === shown?.id} onClick={() => useTerminals.setState({ active: t.id })} title={`${t.name}, ${t.cwd}`} className="truncate py-1 pr-1 pl-2">
                  {place}
                  {t.exitCode !== null && <span className="text-faint"> ended</span>}
                </button>
                <button type="button" aria-label={`Close the ${place} terminal`} onClick={() => void close(t)} className="flex size-5 flex-none items-center justify-center rounded text-faint hover:bg-hover hover:text-text">
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
        <IconButton label="New terminal" size="sm" onClick={() => void open(null)}>
          <Plus size={14} />
        </IconButton>
        {shells.length > 1 && (
          <Menu
            items={shells.map((s) => ({ label: s.name, onSelect: () => void open(s.id) }))}
            trigger={(toggle) => (
              <IconButton label="Choose a shell" size="sm" onClick={toggle}>
                <ChevronDown size={13} />
              </IconButton>
            )}
          />
        )}
      </div>
      {shown && <TerminalView key={shown.id} id={shown.id} />}
      {shown && shown.exitCode !== null && (
        <p className="flex flex-none items-center gap-3 border-t border-line px-3 py-2 text-small text-muted">
          <span className="flex-1">{shown.exitCode === 0 ? 'This terminal has ended.' : `This terminal ended with code ${shown.exitCode}.`}</span>
          <Button size="sm" onClick={() => void open(shown.shell).then(() => close(shown))}>
            Start again
          </Button>
        </p>
      )}
    </div>
  );
}

function TerminalView({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    try {
      return mountTerminal(id, host.current!);
    } catch (e) {
      setFailed((e as Error).message);
      return undefined;
    }
  }, [id]);
  if (failed) return <p className="p-4 text-small text-danger">The terminal couldn't be shown: {failed}</p>;
  return <div ref={host} className="min-h-0 flex-1 overflow-hidden bg-surface pt-1.5 pl-2.5" />;
}
