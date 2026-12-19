// Ctrl+P: find a file of the current project by typing part of its name, as in an editor. "name:42" goes to line 42.
import { File, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call } from '@/lib/api';
import { useApp, useWorkTarget } from '@/stores/app';
import { Kbd } from './ui';

export function GoToFile() {
  const target = useWorkTarget();
  const project = useApp((s) => s.projects.find((p) => p.id === target?.projectId));
  const close = () => useApp.getState().setOverlay(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<string[] | null>(null);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const [, name = '', line] = /^(.*?)(?::(\d+))?$/.exec(text.trim()) ?? [];

  useEffect(() => {
    if (!target) return;
    let live = true;
    const timer = setTimeout(() => {
      call('files.find', { target, query: name }).then(
        (found) => live && setFiles(found),
        () => live && setFiles([]),
      );
    }, 60);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [name, target]);
  useEffect(() => setActive(0), [files]);
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function choose(relPath: string | undefined) {
    if (!relPath || !target) return;
    close();
    useApp.getState().showFile(target, relPath, line ? Number(line) : undefined);
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/25 pt-[12vh]" onMouseDown={close}>
      <div
        role="dialog"
        aria-label="Go to file"
        className="flex h-fit max-h-[64vh] w-[min(640px,92vw)] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-raised shadow-float"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search size={16} className="text-faint" />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              const count = files?.length ?? 0;
              if (e.key === 'Escape') close();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, count - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(files?.[active]);
              }
            }}
            placeholder={project ? `Go to a file in ${project.name}. Add :42 for line 42.` : 'Go to file'}
            aria-label="File name"
            disabled={!target}
            className="h-12 flex-1 bg-transparent text-lead outline-none placeholder:text-faint"
          />
          <Kbd>Esc</Kbd>
        </div>
        {!target ? (
          <p className="px-4 py-6 text-center text-muted">Open a project, or one of its conversations, to find its files.</p>
        ) : (
          <ul ref={list} role="listbox" aria-label="Files" className="overflow-y-auto p-1.5">
            {files?.length === 0 && <li className="px-3 py-6 text-center text-muted">No file matches “{name}”.</li>}
            {files?.map((relPath, i) => {
              const at = relPath.lastIndexOf('/');
              return (
                <li key={relPath} role="option" aria-selected={i === active} data-active={i === active}>
                  <button
                    type="button"
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(relPath)}
                    className={`flex w-full items-center gap-3 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left ${i === active ? 'bg-selected' : ''}`}
                  >
                    <File size={14} className="flex-none text-faint" />
                    <span className="flex-none text-text">{relPath.slice(at + 1)}</span>
                    <span className="min-w-0 truncate font-mono text-caption text-faint">{at > 0 ? relPath.slice(0, at) : ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
