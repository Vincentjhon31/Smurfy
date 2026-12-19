// What can lie on a canvas. A card shows a glimpse until it is opened by clicking into it; then it is the real thing.
// Zoomed far out, every card is just its name, so hundreds of them stay smooth.
import { Handle, NodeResizer, Position, useViewportStore, type NodeProps } from '@xyflow/react';
import { FolderGit2, Maximize2, MessageSquarePlus, MoreHorizontal, PanelRightOpen, Pencil, X } from 'lucide-react';
import { createContext, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { CanvasColor } from '@shared/types';
import { call } from '@/lib/api';
import { SIZES, toggleTask, type CardNode } from '@/lib/canvasModel';
import { plural } from '@/lib/format';
import { useMessages } from '@/lib/useMessages';
import { useAi } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { addCard, addToCanvas, removeCards, updateCard } from '@/stores/canvas';
import { IconButton, Lamp, lampFor, Menu, type MenuItem } from '@/components/ui';
import { ConversationPage } from '@/pages/ConversationPage';
import { useConversationActions } from '@/pages/useConversationActions';

export const CanvasContext = createContext<{ canvasId: string; openId: string | null; setOpen: (id: string | null) => void }>({ canvasId: '', openId: null, setOpen: () => undefined });

/** Below this zoom, text is too small to read. */
const FAR = 0.4;
const useFar = () => useViewportStore((s) => s.transform[2] < FAR);

export const tints: Record<CanvasColor, string> = { amber: 'var(--attention)', green: 'var(--success)', blue: '#4a8fe0', rose: '#d9608a', violet: 'var(--accent)' };
const tinted = (color: CanvasColor | null, strength: number, base: string) => (color ? `color-mix(in srgb, ${tints[color]} ${strength}%, ${base})` : base);

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

function Frame({ id, kind, selected, children, className = '', style }: { id: string; kind: keyof typeof SIZES; selected: boolean; children: ReactNode; className?: string; style?: React.CSSProperties }) {
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={SIZES[kind].minW} minHeight={SIZES[kind].minH} color="var(--accent)" />
      <div
        data-card={id}
        style={style}
        className={`flex h-full w-full flex-col rounded-[var(--radius-panel)] border ${selected ? 'border-accent shadow-[0_0_0_1px_var(--accent)]' : 'border-line-strong'} ${className}`}
      >
        {children}
      </div>
      {SIDES.map((side) => (
        <Handle key={side} id={side} type="source" position={side} aria-label={`Draw an arrow from the ${side}`} />
      ))}
    </>
  );
}

const Far = ({ children }: { children: ReactNode }) => (
  <div className="flex h-full w-full items-center gap-5 overflow-hidden px-6 text-[34px] leading-[42px] font-semibold">{children}</div>
);

function Gone({ what, canvasId, id }: { what: string; canvasId: string; id: string }) {
  return (
    <div className="flex h-full flex-col items-start justify-center gap-2 px-4 text-small text-muted">
      <p>{what}</p>
      <button type="button" className="nodrag font-medium text-accent-strong hover:underline" onClick={() => removeCards(canvasId, [id])}>
        Remove this card
      </button>
    </div>
  );
}

const ConversationCard = memo(function ConversationCard({ id, data, selected }: NodeProps<CardNode>) {
  const { canvasId, openId } = useContext(CanvasContext);
  const c = useApp((s) => s.recent.find((x) => x.id === data.refId));
  const asking = useAi((s) => s.approvals.some((a) => a.conversationId === data.refId));
  const far = useFar();
  const open = openId === id;
  const actions = useConversationActions();
  const { navigate, openSide, choose, refresh, toast } = useApp.getState();

  async function moveToCanvas() {
    const others = useApp.getState().canvases.filter((x) => x.id !== canvasId);
    if (others.length === 0) return toast('There is no other canvas yet. Make one in the sidebar first.');
    const picked = await choose('Move to another canvas', others.map((x) => ({ id: x.id, label: x.name })));
    if (!picked) return;
    await attempt(() => addToCanvas(picked, { kind: 'conversation', refId: c!.id }));
    removeCards(canvasId, [id]);
    toast(`Moved to “${others.find((x) => x.id === picked)!.name}”`, { action: { label: 'Open', run: () => navigate({ name: 'canvas', id: picked }) } });
  }

  if (!c) {
    return (
      <Frame id={id} kind="conversation" selected={selected} className="bg-raised">
        <Gone what="This conversation was deleted, or is in Trash." canvasId={canvasId} id={id} />
      </Frame>
    );
  }
  const lamp = <Lamp state={lampFor(c, asking)} />;
  const items: (MenuItem | 'separator')[] = [
    { label: 'Open in full', icon: <Maximize2 size={14} />, onSelect: () => navigate({ name: 'conversation', id: c.id }) },
    { label: 'Open to the side', icon: <PanelRightOpen size={14} />, onSelect: () => openSide({ name: 'conversation', id: c.id }) },
    { label: 'Rename…', icon: <Pencil size={14} />, onSelect: () => void actions.rename(c).then(() => refresh()) },
    { label: 'Move to another canvas…', icon: <MoreHorizontal size={14} />, onSelect: () => void moveToCanvas() },
    'separator',
    { label: 'Remove from canvas', icon: <X size={14} />, onSelect: () => removeCards(canvasId, [id]) },
  ];

  return (
    <Frame id={id} kind="conversation" selected={selected} className="bg-raised">
      {far ? (
        <Far>
          <span className="scale-[3]">{lamp}</span>
          <span className="line-clamp-4">{c.title}</span>
        </Far>
      ) : (
        <>
          <header className="flex h-10 flex-none items-center gap-2.5 border-b border-line pr-1.5 pl-3">
            {lamp}
            <h3 className="min-w-0 flex-1 truncate font-semibold">{c.title}</h3>
            <div className="nodrag flex">
              <Menu
                items={items}
                trigger={(toggle) => (
                  <IconButton label={`Actions for ${c.title}`} size="sm" onClick={toggle}>
                    <MoreHorizontal size={15} />
                  </IconButton>
                )}
              />
            </div>
          </header>
          {open ? (
            <div className="nodrag nopan nowheel min-h-0 flex-1 cursor-auto">
              <ConversationPage id={c.id} embedded />
            </div>
          ) : (
            <Glimpse id={c.id} version={`${c.updatedAt}:${c.status}`} asking={asking} />
          )}
        </>
      )}
    </Frame>
  );
});

/** The last exchange, live while the agent works. */
function Glimpse({ id, version, asking }: { id: string; version: string; asking: boolean }) {
  const { messages } = useMessages(id, 4, version);
  const question = messages?.findLast((m) => m.role === 'user');
  const reply = messages?.findLast((m) => m.role === 'assistant');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [reply?.content]);
  const step = reply?.meta.tools?.findLast((t) => t.state === 'running');
  return (
    <div data-open className="flex min-h-0 flex-1 cursor-pointer flex-col gap-3 px-3.5 py-3" title="Click to open the conversation here">
      {messages === null ? null : !question ? (
        <p className="text-muted">No messages yet. Click to write the first one.</p>
      ) : (
        <>
          <p className="line-clamp-3 flex-none rounded-[var(--radius-control)] bg-sunken px-3 py-2 text-small wrap-anywhere">{question.content}</p>
          <div ref={box} className="min-h-0 flex-1 overflow-hidden">
            {reply?.content ? (
              <div className="prose-msg pointer-events-none text-small">
                <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                  {reply.content.slice(-3000)}
                </Markdown>
              </div>
            ) : null}
          </div>
          {(asking || reply?.status === 'streaming') && (
            <p className="flex flex-none items-center gap-2.5 text-small text-muted">
              <Lamp state={asking ? 'needs-you' : 'working'} />
              <span className="truncate">{asking ? 'Waiting for your answer' : step ? `${step.name} ${step.summary}` : 'Working'}</span>
            </p>
          )}
          {reply?.meta.error && !asking && <p className="flex-none truncate text-small text-danger">{reply.meta.error.message.split('\n')[0]}</p>}
        </>
      )}
    </div>
  );
}

const ProjectCard = memo(function ProjectCard({ id, data, selected, positionAbsoluteX, positionAbsoluteY, width }: NodeProps<CardNode>) {
  const { canvasId } = useContext(CanvasContext);
  const project = useApp((s) => s.projects.find((p) => p.id === data.refId));
  const far = useFar();
  const { navigate, refresh } = useApp.getState();

  async function newConversation() {
    const c = await attempt(() => call('conversations.create', { projectId: project!.id }));
    if (!c) return;
    await refresh();
    addCard(canvasId, { kind: 'conversation', refId: c.id }, { x: positionAbsoluteX + (width ?? 300) + 40 + SIZES.conversation.w / 2, y: positionAbsoluteY + SIZES.conversation.h / 2 });
  }

  return (
    <Frame id={id} kind="project" selected={selected} className="bg-raised">
      {!project ? (
        <Gone what="This project was removed from Smurfy." canvasId={canvasId} id={id} />
      ) : far ? (
        <Far>
          <FolderGit2 size={36} className="flex-none" />
          <span className="truncate">{project.name}</span>
        </Far>
      ) : (
        <>
          <div className="min-h-0 flex-1 px-3.5 pt-3">
            <h3 className="flex items-center gap-2 font-semibold">
              <FolderGit2 size={15} className="flex-none text-muted" />
              <span className="truncate">{project.name}</span>
            </h3>
            <p className={`mt-1 truncate font-mono text-caption ${project.folderExists ? 'text-faint' : 'text-danger'}`}>{project.rootPath}</p>
          </div>
          <footer className="nodrag flex flex-none items-center gap-1 border-t border-line px-2 py-1.5 text-small">
            <button type="button" className="rounded px-1.5 py-0.5 text-muted hover:text-text hover:underline" onClick={() => navigate({ name: 'project', id: project.id })}>
              {plural(project.conversationCount, 'conversation')}
            </button>
            <span className="flex-1" />
            <button type="button" className="flex items-center gap-1.5 rounded px-1.5 py-0.5 font-medium text-accent-strong hover:underline" onClick={() => void newConversation()}>
              <MessageSquarePlus size={13} /> New conversation
            </button>
          </footer>
        </>
      )}
    </Frame>
  );
});

const NoteCard = memo(function NoteCard({ id, data, selected }: NodeProps<CardNode>) {
  const { canvasId, openId, setOpen } = useContext(CanvasContext);
  const far = useFar();
  const open = openId === id;
  return (
    <Frame id={id} kind="note" selected={selected} style={{ background: tinted(data.color, 16, 'var(--raised)') }}>
      {far && !open ? (
        <Far>
          <span className="line-clamp-4">{data.content.split('\n').find((l) => l.trim())?.replace(/^[#\-*\s[\]x]+/, '') ?? 'Empty note'}</span>
        </Far>
      ) : (
        <NoteBody content={data.content} editing={open} onChange={(content) => updateCard(canvasId, id, { content })} onDone={() => setOpen(null)} />
      )}
    </Frame>
  );
});

/** A note: read as formatted text, written as Markdown. Tasks can be ticked without opening it. */
export function NoteBody({ content, editing, onChange, onDone }: { content: string; editing: boolean; onChange: (content: string) => void; onDone: () => void }) {
  const [text, setText] = useState(content);
  const latest = useRef(text);
  latest.current = text;
  const saved = useRef(content);
  saved.current = content;

  useEffect(() => setText(content), [content]);
  // One undo step per edit: saved when the note is left, whichever way that happens.
  useEffect(() => {
    if (!editing) return;
    return () => {
      if (latest.current !== saved.current) onChange(latest.current);
    };
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  if (editing) {
    return (
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone();
          e.stopPropagation();
        }}
        maxLength={50_000}
        aria-label="Note"
        placeholder="Write in Markdown. A line that starts with - [ ] is a task."
        className="nodrag nopan nowheel h-full w-full resize-none rounded-[var(--radius-panel)] bg-transparent px-3.5 py-3 leading-[21px] outline-none placeholder:text-faint"
      />
    );
  }
  return (
    <div data-open className="h-full overflow-hidden px-3.5 py-3">
      {content.trim() ? (
        <div className="prose-msg">
          <Markdown
            remarkPlugins={[remarkGfm]}
            skipHtml
            components={{
              a: ({ href, children }) => (
                <a href={href} target="_blank" rel="noreferrer" className="nodrag">
                  {children}
                </a>
              ),
              li: ({ node, children, className }) => (
                <li
                  className={className}
                  onClick={(e) => {
                    const line = node?.position?.start.line;
                    if (!(e.target instanceof HTMLInputElement) || !line) return;
                    e.stopPropagation();
                    onChange(toggleTask(content, line));
                  }}
                >
                  {children}
                </li>
              ),
              input: ({ checked }) => <input type="checkbox" checked={checked ?? false} readOnly className="nodrag mr-1.5 accent-[var(--accent)]" />,
            }}
          >
            {content}
          </Markdown>
        </div>
      ) : (
        <p className="text-faint">Empty note. Click to write.</p>
      )}
    </div>
  );
}

const GroupCard = memo(function GroupCard({ id, data, selected }: NodeProps<CardNode>) {
  const { canvasId } = useContext(CanvasContext);
  const far = useFar();
  return (
    <Frame id={id} kind="group" selected={selected} style={{ background: tinted(data.color, 9, 'color-mix(in srgb, var(--text) 3%, transparent)'), borderStyle: 'dashed' }}>
      <h3
        className={`truncate px-4 py-2.5 font-semibold text-muted ${far ? 'text-[40px] leading-[48px]' : 'text-lead'}`}
        onDoubleClick={() =>
          void useApp
            .getState()
            .prompt({ title: 'Rename group', label: 'Name', initial: data.content, confirmLabel: 'Rename' })
            .then((name) => name && updateCard(canvasId, id, { content: name }))
        }
      >
        {data.content || 'Group'}
      </h3>
    </Frame>
  );
});

export const cardTypes = { conversation: ConversationCard, project: ProjectCard, note: NoteCard, frame: GroupCard };
