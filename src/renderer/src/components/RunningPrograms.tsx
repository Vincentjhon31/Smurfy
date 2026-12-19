// Programs agents left running in the background, such as a dev server: listed from the status bar, each with Stop.
import { Square, TerminalSquare } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RunningProgram } from '@shared/types';
import { call, on } from '@/lib/api';
import { plural, relativeTime } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { Button, Floating } from './ui';

function usePrograms(): RunningProgram[] {
  const [programs, setPrograms] = useState<RunningProgram[]>([]);
  useEffect(() => {
    const load = () => void call('programs.list').then(setPrograms, () => undefined);
    load();
    return on('programs.changed', load);
  }, []);
  return programs;
}

export function RunningProgramsButton() {
  const programs = usePrograms();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  useEffect(() => {
    if (programs.length === 0) setOpen(false);
  }, [programs.length]);
  if (programs.length === 0) return null;

  async function stop(id: string | 'all') {
    setStopping(id);
    await attempt(() => (id === 'all' ? call('programs.stopAll') : call('programs.stop', { id })));
    setStopping(null);
  }

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Programs agents started in the background, such as dev servers"
        className="flex items-center gap-1.5 font-medium text-text hover:underline"
      >
        <TerminalSquare size={12} />
        {plural(programs.length, 'program')} running
      </button>
      {open && (
        <Floating anchor={anchor} onClose={() => setOpen(false)} role="dialog" label="Programs left running" align="start" side="top" className="w-[420px] p-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="font-semibold">Left running by agents</h2>
            {programs.length > 1 && (
              <Button size="sm" variant="ghost" icon={<Square size={12} />} disabled={stopping !== null} onClick={() => void stop('all')}>
                Stop all
              </Button>
            )}
          </div>
          <p className="mb-2 text-small text-muted">They keep running until you stop them, also after Smurfy closes.</p>
          <ul className="flex flex-col divide-y divide-line">
            {programs.map((p) => (
              <li key={p.id} className="flex items-start gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.description ?? p.name}</p>
                  <p className="selectable truncate font-mono text-caption text-muted" title={p.command}>
                    {p.command}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      useApp.getState().navigate({ name: 'conversation', id: p.conversationId });
                    }}
                    className="truncate text-caption text-faint hover:text-text hover:underline"
                  >
                    From “{p.conversationTitle}”, {relativeTime(p.since)}
                  </button>
                </div>
                <Button size="sm" icon={<Square size={12} />} disabled={stopping !== null} onClick={() => void stop(p.id)}>
                  {stopping === p.id ? 'Stopping…' : 'Stop'}
                </Button>
              </li>
            ))}
          </ul>
        </Floating>
      )}
    </>
  );
}
