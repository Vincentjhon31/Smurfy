// A project's files, and a quick look into one of them.
import { ArrowLeft, ChevronRight, Code2, Copy, Eye, File, Folder, FolderOpen, RefreshCw, Search, X } from 'lucide-react';
import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { common, createLowlight } from 'lowlight';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import type { FileContent, FileEntry, TextHit, WorkTarget } from '@shared/types';
import { call, on } from '@/lib/api';
import { fileSize } from '@/lib/format';
import { copyText, editorNames } from '@/lib/menus';
import { attempt, useApp } from '@/stores/app';
import { showContextMenu } from '@/components/ContextMenu';
import { Button, IconButton, type MenuEntry } from '@/components/ui';

/** Right-click on a file or folder of the target. An empty path is the folder itself. */
function entryMenu(target: WorkTarget, relPath: string, first: MenuEntry[]): MenuEntry[] {
  const copyFull = () => void attempt(() => call('files.fullPath', { target, relPath })).then((full) => (full ? copyText(full, 'Path copied') : undefined));
  return [
    ...first,
    ...(first.length > 0 ? (['separator'] as const) : []),
    { label: 'Show in File Explorer', icon: <FolderOpen size={14} />, onSelect: () => void attempt(() => call('files.reveal', { target, relPath })) },
    { label: 'Copy path', icon: <Copy size={14} />, onSelect: copyFull },
    ...(relPath ? [{ label: 'Copy relative path', onSelect: () => void copyText(relPath, 'Relative path copied') }] : []),
  ];
}

export function FilesPanel({ target, wide = false }: { target: WorkTarget; wide?: boolean }) {
  const project = useApp((s) => s.projects.find((p) => p.id === target.projectId));
  const [reload, setReload] = useState(0);
  const [file, setFile] = useState<string | null>(null);
  const [line, setLine] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const key = `${target.projectId}:${target.copyOf}`;
  const open = (relPath: string, at: number | null = null) => {
    setFile(relPath);
    setLine(at);
  };

  useEffect(() => setFile(null), [key]);
  // Go to file, or a search hit, asked for this folder.
  const request = useApp((s) => s.fileRequest);
  useEffect(() => {
    if (request && request.target.projectId === target.projectId && request.target.copyOf === target.copyOf) open(request.relPath, request.line);
  }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  // An agent changed files: read again, without closing folders.
  useEffect(() => on('run.message', (m) => void (m.meta.changes && setReload((n) => n + 1))), []);

  if (project && !project.folderExists) return <p className="p-4 text-small text-danger">The folder {project.rootPath} can't be found. It may have been moved or deleted.</p>;

  const tree = (
    <div className="h-full overflow-y-auto py-2">
      <div className="flex items-center gap-1 px-3 pb-1">
        <span className="flex-1 truncate font-mono text-caption text-faint" title={project?.rootPath} onContextMenu={(e) => showContextMenu(e, entryMenu(target, '', [{ label: 'Reload files', icon: <RefreshCw size={14} />, onSelect: () => setReload((n) => n + 1) }]))}>
          {target.copyOf ? "This conversation's own copy" : project?.rootPath}
        </span>
        <IconButton label="Search in the files" size="sm" onClick={() => setSearching((s) => !s)} className={searching ? 'text-text' : ''}>
          <Search size={13} />
        </IconButton>
        <IconButton label="Reload files" size="sm" onClick={() => setReload((n) => n + 1)}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      {searching ? (
        <TextSearch key={key} target={target} current={file} onOpen={open} onClose={() => setSearching(false)} />
      ) : (
        <FileList key={key} target={target} relPath="" depth={0} reload={reload} current={file} onOpen={(relPath) => open(relPath)} />
      )}
    </div>
  );
  if (wide) {
    return (
      <div className="flex h-full">
        <div className="w-72 flex-none border-r border-line">{tree}</div>
        <div className="min-w-0 flex-1">{file ? <FileView target={target} relPath={file} line={line} reload={reload} /> : <p className="p-6 text-muted">Choose a file to look at it here.</p>}</div>
      </div>
    );
  }
  return (
    <>
      {/* Kept while a file is shown, so its folders are still open afterwards. */}
      <div className={file ? 'hidden' : 'h-full'}>{tree}</div>
      {file && <FileView target={target} relPath={file} line={line} reload={reload} onBack={() => setFile(null)} />}
    </>
  );
}

/** Lines in the files that contain what is typed, by file. */
function TextSearch({ target, current, onOpen, onClose }: { target: WorkTarget; current: string | null; onOpen: (relPath: string, line: number) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ hits: TextHit[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const text = query.trim();
    setError(null);
    if (text.length < 2) return setFound(null);
    let live = true;
    const timer = setTimeout(() => {
      call('files.search', { target, query: text }).then(
        (r) => live && setFound(r),
        (e: Error) => live && setError(e.message),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const byFile = useMemo(() => {
    const groups = new Map<string, TextHit[]>();
    for (const hit of found?.hits ?? []) groups.set(hit.relPath, [...(groups.get(hit.relPath) ?? []), hit]);
    return [...groups.entries()];
  }, [found]);

  return (
    <div className="px-2">
      <div className="mb-1.5 flex items-center gap-1 rounded-[var(--radius-control)] border border-line bg-surface pr-0.5 pl-2 focus-within:border-accent">
        <Search size={13} className="flex-none text-faint" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
          placeholder="Search in the files"
          aria-label="Search in the files"
          className="h-7 min-w-0 flex-1 bg-transparent text-small outline-none placeholder:text-faint"
        />
        <IconButton label="Close the search" size="sm" onClick={onClose}>
          <X size={12} />
        </IconButton>
      </div>
      {error && <p className="px-1 text-small text-danger">{error}</p>}
      {found && found.hits.length === 0 && <p className="px-1 text-small text-faint">Nothing contains “{query.trim()}”.</p>}
      {found && found.hits.length > 0 && (
        <p className="px-1 pb-1 text-caption text-faint">
          {found.truncated ? 'The first ' : ''}
          {found.hits.length} {found.hits.length === 1 ? 'line' : 'lines'} in {byFile.length} {byFile.length === 1 ? 'file' : 'files'}
        </p>
      )}
      <ul>
        {byFile.map(([relPath, hits]) => (
          <li key={relPath} className="mb-1">
            <p className="truncate px-1 font-mono text-caption text-muted" title={relPath}>
              {relPath}
            </p>
            <ul>
              {hits.map((h) => (
                <li key={h.line}>
                  <button
                    type="button"
                    onClick={() => onOpen(h.relPath, h.line)}
                    aria-current={current === h.relPath ? 'true' : undefined}
                    className="flex w-full gap-2 rounded-[var(--radius-tag)] px-1 py-0.5 text-left font-mono text-caption hover:bg-hover"
                  >
                    <span className="w-8 flex-none text-right text-faint tabular-nums">{h.line}</span>
                    <span className="truncate text-text">
                      <Marked text={h.text} query={query.trim()} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Marked({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0 || !query) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="hit">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

interface TreeProps {
  target: WorkTarget;
  depth: number;
  reload: number;
  current: string | null;
  onOpen: (relPath: string) => void;
}

function FileList({ relPath, ...props }: TreeProps & { relPath: string }) {
  const { target, depth, reload } = props;
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    call('files.list', { target, relPath })
      .then((list) => {
        if (!live) return;
        setEntries(list);
        setError(null);
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [target.projectId, target.copyOf, relPath, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const indent = { paddingLeft: 12 + depth * 14 };
  if (error) return <p className="px-3 py-1 text-small text-danger" style={indent}>{error}</p>;
  if (!entries) return <p className="px-3 py-1 text-small text-faint" style={indent}>Loading…</p>;
  if (entries.length === 0) return <p className="px-3 py-1 text-small text-faint" style={indent}>Empty folder</p>;
  return (
    <ul>
      {entries.map((e) => (
        <FileRow key={e.relPath} entry={e} {...props} />
      ))}
    </ul>
  );
}

function FileRow({ entry, ...props }: TreeProps & { entry: FileEntry }) {
  const [open, setOpen] = useState(false);
  const isDir = entry.kind === 'dir';
  const editor = editorNames[useApp.getState().settings?.editor ?? 'vscode'];
  const menu = (): MenuEntry[] =>
    entryMenu(
      props.target,
      entry.relPath,
      isDir
        ? [{ label: open ? 'Collapse' : 'Expand', icon: <ChevronRight size={14} className={open ? 'rotate-90' : ''} />, onSelect: () => setOpen((o) => !o) }]
        : [
            { label: 'Look at it here', icon: <Eye size={14} />, onSelect: () => props.onOpen(entry.relPath) },
            { label: `Open in ${editor}`, icon: <Code2 size={14} />, onSelect: () => void attempt(() => call('files.edit', { target: props.target, relPath: entry.relPath })) },
          ],
    );
  return (
    <li>
      <button
        type="button"
        onClick={() => (isDir ? setOpen((o) => !o) : props.onOpen(entry.relPath))}
        onContextMenu={(e) => showContextMenu(e, menu())}
        title={entry.relPath}
        aria-expanded={isDir ? open : undefined}
        aria-current={props.current === entry.relPath ? 'true' : undefined}
        className={`flex h-[26px] w-full items-center gap-1.5 pr-3 text-left text-small text-text hover:bg-hover ${props.current === entry.relPath ? 'bg-selected' : ''}`}
        style={{ paddingLeft: 10 + props.depth * 14 }}
      >
        <ChevronRight size={12} className={`flex-none text-faint transition-transform ${isDir ? '' : 'invisible'} ${open ? 'rotate-90' : ''}`} />
        {isDir ? open ? <FolderOpen size={14} className="flex-none text-muted" /> : <Folder size={14} className="flex-none text-muted" /> : <File size={14} className="flex-none text-faint" />}
        <span className="flex-1 truncate">{entry.name}</span>
        {!isDir && <span className="flex-none text-caption text-faint">{fileSize(entry.size)}</span>}
      </button>
      {isDir && open && <FileList {...props} relPath={entry.relPath} depth={props.depth + 1} />}
    </li>
  );
}

function FileView({ target, relPath, line, reload, onBack }: { target: WorkTarget; relPath: string; line: number | null; reload: number; onBack?: () => void }) {
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call('files.read', { target, relPath }).then(
      (c) => {
        if (!live) return;
        setContent(c);
        setError(null);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [target.projectId, target.copyOf, relPath, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section aria-label={relPath} className="flex h-full flex-col">
      <header className="flex h-9 flex-none items-center gap-1.5 border-b border-line px-2">
        {onBack && (
          <IconButton label="Back to the files" size="sm" onClick={onBack}>
            <ArrowLeft size={14} />
          </IconButton>
        )}
        <h3 className="min-w-0 flex-1 truncate text-left font-mono text-small" title={relPath} dir="rtl">
          <bdi>{relPath}</bdi>
        </h3>
        <Button size="sm" variant="ghost" icon={<Code2 size={13} />} onClick={() => void attempt(() => call('files.edit', { target, relPath }))}>
          Edit
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <p className="p-4 text-small text-danger">{error}</p>
        ) : !content ? null : content.kind === 'image' ? (
          <div className="p-4">
            <img src={content.dataUrl} alt={relPath} className="max-w-full rounded-[var(--radius-tag)] border border-line" />
            <p className="mt-2 text-caption text-faint">{fileSize(content.size)}</p>
          </div>
        ) : content.kind === 'binary' ? (
          <p className="p-4 text-small text-muted">This isn't a text file ({fileSize(content.size)}). Choose Edit to open it in another app.</p>
        ) : (
          <>
            <Code text={content.text} name={relPath} line={line} />
            {content.truncated && <p className="border-t border-line p-3 text-small text-muted">Only the first 1 MB of {fileSize(content.size)} is shown.</p>}
          </>
        )}
      </div>
    </section>
  );
}

const lowlight = createLowlight(common);
const LANGUAGES: Record<string, string> = { ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python', rb: 'ruby', rs: 'rust', sh: 'bash', html: 'xml', vue: 'xml', svg: 'xml', yml: 'yaml', md: 'markdown', h: 'c', cs: 'csharp', kt: 'kotlin', toml: 'ini', env: 'ini', blade: 'xml' };
const MAX_COLORED = 250_000;

/** Text with line numbers and, up to a sensible size, colors. The colored tree becomes React elements, never HTML text. */
function Code({ text, name, line }: { text: string; name: string; /** Marked, and scrolled to. */ line: number | null }) {
  const mark = useRef<HTMLDivElement>(null);
  // In braces: scrollIntoView can return a promise, which React would take for a clean-up function.
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' });
  }, [line, text]);
  const colored = useMemo(() => {
    const base = name.split('/').pop()!.toLowerCase();
    const extension = base.endsWith('.blade.php') ? 'blade' : base.startsWith('.env') ? 'env' : (base.split('.').pop() ?? '');
    const language = base === 'dockerfile' ? 'dockerfile' : (LANGUAGES[extension] ?? extension);
    if (text.length > MAX_COLORED || !lowlight.registered(language)) return text;
    return toJsxRuntime(lowlight.highlight(language, text), { Fragment, jsx, jsxs });
  }, [text, name]);
  const numbers = useMemo(() => Array.from({ length: text.split('\n').length - (text.endsWith('\n') ? 1 : 0) }, (_, i) => i + 1).join('\n'), [text]);
  return (
    <div className="relative flex min-w-fit py-2 font-mono text-small leading-[19px]">
      {line !== null && <div ref={mark} aria-hidden="true" className="pointer-events-none absolute inset-x-0 h-[19px] bg-accent-soft" style={{ top: 8 + (line - 1) * 19 }} />}
      <pre aria-hidden="true" className="relative flex-none px-3 text-right text-faint select-none">
        {numbers}
      </pre>
      <pre className="code selectable relative flex-1 pr-4">{colored}</pre>
    </div>
  );
}
