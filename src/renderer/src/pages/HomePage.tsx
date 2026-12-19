import { CircleHelp, FolderGit2, FolderPlus, MessageCircleQuestion, MessageSquarePlus } from 'lucide-react';
import type { ProviderId } from '@shared/types';
import { call } from '@/lib/api';
import { plural, relativeTime } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { Button, Lamp, lampFor } from '@/components/ui';
import { showContextMenu } from '@/components/ContextMenu';
import { conversationMenu, projectMenu } from '@/lib/menus';
import { Logo } from '@/components/Logo';
import { useAccounts } from '@/stores/ai';

export function HomePage() {
  const projects = useApp((s) => s.projects);
  const recent = useApp((s) => s.recent);
  const navigate = useApp((s) => s.navigate);
  const refresh = useApp((s) => s.refresh);
  const newProject = useApp((s) => s.newProject);
  // Just asking ChatGPT something needs no project.
  const hasChatGpt = useAccounts().some((a) => a.providerId === 'codex');

  async function startConversation(projectId: string | null, providerId?: ProviderId) {
    const c = await attempt(() => call('conversations.create', { projectId, ...(providerId ? { providerId } : {}) }));
    if (!c) return;
    await refresh();
    navigate({ name: 'conversation', id: c.id });
  }

  async function addProject() {
    const p = await newProject();
    if (p) navigate({ name: 'project', id: p.id });
  }

  const isNew = projects.length === 0 && recent.length === 0;

  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-12 pb-16">
      {isNew ? (
        <section className="flex flex-col items-start gap-5">
          <Logo size={44} />
          <div>
            <h1 className="text-display font-semibold tracking-[-0.015em]">Start with a project folder</h1>
            <p className="mt-2 max-w-[56ch] text-lead text-muted">
              Link a folder of code, and every conversation you start in it works there. Your conversations are saved on this computer.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" icon={<FolderPlus size={15} />} onClick={addProject}>
              Link a project folder
            </Button>
            <Button icon={<MessageSquarePlus size={15} />} onClick={() => void startConversation(null)}>
              Start a conversation without one
            </Button>
            {hasChatGpt && (
              <Button icon={<MessageCircleQuestion size={15} />} onClick={() => void startConversation(null, 'codex')}>
                Ask ChatGPT
              </Button>
            )}
            <Button variant="ghost" icon={<CircleHelp size={15} />} onClick={() => navigate({ name: 'help' })}>
              How to use Smurfy
            </Button>
          </div>
        </section>
      ) : (
        <>
          <header className="flex items-end justify-between gap-4">
            <h1 className="text-display font-semibold tracking-[-0.015em]">Pick up where you left off</h1>
            <div className="flex gap-2">
              {hasChatGpt && (
                <Button icon={<MessageCircleQuestion size={15} />} onClick={() => void startConversation(null, 'codex')} title="A new conversation with ChatGPT, outside any project">
                  Ask ChatGPT
                </Button>
              )}
              <Button icon={<FolderPlus size={15} />} onClick={addProject}>
                Link a project
              </Button>
              <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={() => void startConversation(null)}>
                New conversation
              </Button>
            </div>
          </header>

          <section className="mt-8" aria-labelledby="continue-heading">
            <h2 id="continue-heading" className="mb-2 text-small font-semibold text-muted">
              Conversations
            </h2>
            {recent.length === 0 ? (
              <p className="text-muted">No conversations yet. Start one from a project below.</p>
            ) : (
              <ol className="flex flex-col">
                {recent.slice(0, 7).map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => navigate({ name: 'conversation', id: c.id })}
                      onContextMenu={(e) => showContextMenu(e, conversationMenu(c))}
                      className="-mx-3 flex w-[calc(100%+24px)] items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-left hover:bg-hover"
                    >
                      <Lamp state={lampFor(c)} />
                      <span className="min-w-0 flex-1 truncate font-medium">{c.title}</span>
                      <span className="max-w-[30%] flex-none truncate text-small text-muted">{c.projectName ?? 'Not in a project'}</span>
                      <span className="w-20 flex-none text-right text-caption text-faint">{relativeTime(c.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="mt-10" aria-labelledby="projects-heading">
            <h2 id="projects-heading" className="mb-2 text-small font-semibold text-muted">
              Projects
            </h2>
            {projects.length === 0 ? (
              <p className="text-muted">
                No projects yet.{' '}
                <button type="button" onClick={addProject} className="font-medium text-accent-strong hover:underline">
                  Link a folder
                </button>{' '}
                so conversations can work in it.
              </p>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
                {projects.map((p) => (
                  <li key={p.id} className="flex flex-col rounded-[var(--radius-panel)] border border-line bg-raised" onContextMenu={(e) => showContextMenu(e, projectMenu(p))}>
                    <button type="button" onClick={() => navigate({ name: 'project', id: p.id })} className="flex flex-1 flex-col gap-1 p-3.5 text-left">
                      <span className="flex items-center gap-2 font-semibold">
                        <FolderGit2 size={15} className="text-muted" />
                        <span className="truncate">{p.name}</span>
                      </span>
                      <span className={`truncate font-mono text-caption ${p.folderExists ? 'text-faint' : 'text-danger'}`} title={p.rootPath}>
                        {p.folderExists ? p.rootPath : `Missing: ${p.rootPath}`}
                      </span>
                    </button>
                    <div className="flex items-center justify-between border-t border-line px-3.5 py-2 text-small text-muted">
                      <span>{plural(p.conversationCount, 'conversation')}</span>
                      <button type="button" onClick={() => void startConversation(p.id)} className="font-medium text-accent-strong hover:underline">
                        New conversation
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
