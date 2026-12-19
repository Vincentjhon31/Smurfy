import { Code2, Copy, FolderOpen, FolderPlus, GitBranch, MessageSquarePlus, MoreHorizontal, Pencil, RefreshCw, Unlink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Conversation, GitStatus, Project } from '@shared/types';
import { call } from '@/lib/api';
import { plural } from '@/lib/format';
import { copyText, editorNames, removeProject, renameProject } from '@/lib/menus';
import { attempt, useApp } from '@/stores/app';
import { Button, EmptyState, IconButton, Menu, Tag } from '@/components/ui';
import { ConversationList } from './ConversationList';

export function ProjectPage({ id }: { id: string }) {
  const project = useApp((s) => s.projects.find((p) => p.id === id));
  const version = useApp((s) => s.version);
  const editor = useApp((s) => s.settings?.editor ?? 'vscode');
  const { navigate, refresh } = useApp.getState();
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const [git, setGit] = useState<GitStatus | null>(null);

  useEffect(() => {
    void call('conversations.list', { scope: { kind: 'project', projectId: id } }).then(setConversations, () => setConversations([]));
  }, [id, version]);

  const loadGit = () => {
    setGit(null);
    void call('projects.gitStatus', { id }).then(setGit, () => setGit(null));
  };
  useEffect(loadGit, [id]);

  if (!project) return <EmptyState title="This project no longer exists" body="It may have been removed from Smurfy." />;

  async function newConversation() {
    const c = await attempt(() => call('conversations.create', { projectId: id }));
    if (!c) return;
    await refresh();
    navigate({ name: 'conversation', id: c.id });
  }

  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-16">
      <header className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-display font-semibold tracking-[-0.015em]">{project.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-small">
            <span className={`truncate font-mono ${project.folderExists ? 'text-muted' : 'text-danger'}`} title={project.rootPath}>
              {project.rootPath}
            </span>
            <GitChip git={git} onReload={loadGit} />
          </div>
          {!project.folderExists && (
            <p className="mt-2 text-small text-danger">This folder can't be found. It may have been moved, renamed or deleted.</p>
          )}
        </div>
        <div className="flex flex-none items-center gap-2">
          <Button icon={<FolderOpen size={15} />} onClick={() => void attempt(() => call('projects.openFolder', { id }))} disabled={!project.folderExists}>
            Open folder
          </Button>
          <Button icon={<Code2 size={15} />} onClick={() => void attempt(() => call('projects.openInEditor', { id }))} disabled={!project.folderExists}>
            Open in {editorNames[editor]}
          </Button>
          <Menu
            items={[
              { label: 'Rename…', icon: <Pencil size={14} />, onSelect: () => void renameProject(project) },
              { label: 'Copy path', icon: <Copy size={14} />, onSelect: () => void copyText(project.rootPath, 'Path copied') },
              'separator',
              { label: 'Remove from Smurfy…', icon: <Unlink size={14} />, danger: true, onSelect: () => void removeProject(project) },
            ]}
            trigger={(toggle) => (
              <IconButton label="Project actions" onClick={toggle}>
                <MoreHorizontal size={16} />
              </IconButton>
            )}
          />
        </div>
      </header>

      <section className="mt-9" aria-labelledby="project-conversations">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="project-conversations" className="text-small font-semibold text-muted">
            Conversations
          </h2>
          <Button size="sm" variant="primary" icon={<MessageSquarePlus size={14} />} onClick={newConversation}>
            New conversation
          </Button>
        </div>
        {conversations === null ? (
          <p className="text-muted">Loading…</p>
        ) : conversations.length === 0 ? (
          <p className="rounded-[var(--radius-panel)] border border-dashed border-line-strong px-4 py-6 text-muted">
            No conversations in this project yet. A conversation started here works in {project.rootPath}.
          </p>
        ) : (
          <ConversationList items={conversations} showProject={false} />
        )}
      </section>

      <Folders project={project} />
      <InstructionsEditor projectId={id} initial={project.instructions} />
    </div>
  );
}

/** A project can be more than one folder, such as a website and the server behind it. */
function Folders({ project }: { project: Project }) {
  const { refresh, toast } = useApp.getState();
  async function change(action: () => Promise<Project | null>) {
    if (await attempt(action)) await refresh();
  }
  return (
    <section className="mt-9" aria-labelledby="project-folders">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="project-folders" className="text-small font-semibold text-muted">
          Folders
        </h2>
        <Button size="sm" icon={<FolderPlus size={14} />} onClick={() => void change(() => call('projects.addFolder', { id: project.id }))}>
          Add a folder
        </Button>
      </div>
      <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-raised">
        {[project.rootPath, ...project.folders].map((path, i) => (
          <li key={path} className="flex items-center gap-2 px-3 py-1.5">
            <button type="button" title="Open in File Explorer" className="min-w-0 flex-1 truncate py-1 text-left font-mono text-small hover:underline" onClick={() => void attempt(() => call('projects.openFolder', { id: project.id, ...(i > 0 ? { path } : {}) }))}>
              {path}
            </button>
            {i === 0 ? (
              <Tag>Main folder</Tag>
            ) : (
              <IconButton
                label={`Take ${path} out of this project`}
                size="sm"
                onClick={() =>
                  void change(async () => {
                    const updated = await call('projects.removeFolder', { id: project.id, path });
                    toast('Taken out of the project. The folder itself is still on your computer.');
                    return updated;
                  })
                }
              >
                <X size={14} />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
      {project.folders.length > 0 && (
        <p className="mt-2 max-w-[72ch] text-small text-muted">Agents may use every folder here, within what each conversation allows. Files, Changes, Undo and separate copies work with the main folder only.</p>
      )}
    </section>
  );
}

function GitChip({ git, onReload }: { git: GitStatus | null; onReload: () => void }) {
  if (!git) return <span className="text-faint">Checking git…</span>;
  if (git.error) return <span className="text-faint" title={git.error}>Git status unavailable</span>;
  if (!git.isRepo) return <span className="text-faint">Not a git repository</span>;
  return (
    <span className="flex items-center gap-1.5">
      <Tag>
        <GitBranch size={12} />
        {git.branch ?? 'unknown branch'}
      </Tag>
      <span className={git.changedFiles > 0 ? 'text-attention' : 'text-muted'}>
        {git.changedFiles > 0 ? `${plural(git.changedFiles, 'changed file')}` : 'No uncommitted changes'}
      </span>
      {(git.ahead > 0 || git.behind > 0) && (
        <span className="text-muted">
          {git.ahead > 0 && `${git.ahead} ahead`} {git.behind > 0 && `${git.behind} behind`}
        </span>
      )}
      <IconButton label="Check git again" size="sm" onClick={onReload}>
        <RefreshCw size={12} />
      </IconButton>
    </span>
  );
}

/** Saves a moment after typing stops, and when the box loses focus. */
function InstructionsEditor({ projectId, initial }: { projectId: string; initial: string }) {
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<'saved' | 'unsaved' | 'saving' | 'error'>('saved');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(initial);

  useEffect(() => {
    setValue(initial);
    latest.current = initial;
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(text: string) {
    if (text === latest.current) return setState('saved');
    setState('saving');
    try {
      await call('projects.update', { id: projectId, instructions: text });
      latest.current = text;
      setState('saved');
    } catch {
      setState('error');
    }
  }

  return (
    <section className="mt-10" aria-labelledby="project-instructions">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 id="project-instructions" className="text-small font-semibold text-muted">
          Instructions for agents in this project
        </h2>
        <span className={`text-caption ${state === 'error' ? 'text-danger' : 'text-faint'}`} aria-live="polite">
          {state === 'saving' ? 'Saving…' : state === 'unsaved' ? 'Not saved yet' : state === 'error' ? 'Not saved. Check the data folder is writable.' : 'Saved'}
        </span>
      </div>
      <textarea
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setState('unsaved');
          clearTimeout(timer.current);
          const text = e.target.value;
          timer.current = setTimeout(() => void save(text), 700);
        }}
        onBlur={() => {
          clearTimeout(timer.current);
          void save(value);
        }}
        rows={7}
        maxLength={20000}
        placeholder={'For example: This is a Laravel 11 app. Run tests with `php artisan test`. Never edit files in vendor/.'}
        className="w-full resize-y rounded-[var(--radius-panel)] border border-line bg-raised px-3.5 py-3 leading-[21px] outline-none placeholder:text-faint focus:border-accent"
      />
      <p className="mt-1.5 text-small text-faint">Every conversation in this project follows these. Changes reach running conversations with their next message.</p>
    </section>
  );
}
