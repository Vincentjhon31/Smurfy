import { FileDown, FolderInput, GitBranch, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { exportConversation } from '@/lib/exportConversation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Account, type Attachment, type Conversation } from '@shared/types';
import { call, droppedFolders } from '@/lib/api';
import { useMessages } from '@/lib/useMessages';
import { accountFor, accountName, aiName, useAccounts, useAi } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { ApprovalCard } from '@/components/Approvals';
import { CopyBar } from '@/components/CopyBar';
import { accountState, Composer } from '@/components/Composer';
import { ErrorCard, MessageView } from '@/components/MessageView';
import { EmptyState, IconButton, Menu } from '@/components/ui';
import { useConversationActions } from './useConversationActions';

/** A long conversation opens with its newest messages. Earlier ones are drawn as you scroll up to them. */
const AT_ONCE = 40;

/** What was typed but not sent, per conversation, until the app closes. */
const drafts = new Map<string, string>();

/** Files added but not sent, the same way. */
const draftFiles = new Map<string, Attachment[]>();

/** `embedded`: inside a canvas card, which has its own title bar. */
export function ConversationPage({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const version = useApp((s) => s.version);
  const accounts = useAccounts();
  const approvals = useAi((s) => s.approvals);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const { messages, setMessages, error } = useMessages(id, null, version);
  const [draft, setDraft] = useState(() => drafts.get(id) ?? '');
  useEffect(() => void (draft ? drafts.set(id, draft) : drafts.delete(id)), [id, draft]);
  const [files, setFiles] = useState<Attachment[]>(() => draftFiles.get(id) ?? []);
  useEffect(() => void (files.length > 0 ? draftFiles.set(id, files) : draftFiles.delete(id)), [id, files]);
  const [dropping, setDropping] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [drawn, setDrawn] = useState(AT_ONCE);
  /** The height below the top edge, while earlier messages are being added above it. */
  const keep = useRef<number | null>(null);
  const [compacting, setCompacting] = useState(false);
  const actions = useConversationActions();
  const { refresh, navigate, choose, toast } = useApp.getState();

  useEffect(() => {
    let live = true;
    call('conversations.get', { id }).then(
      (c) => live && setConversation(c),
      () => undefined, // useMessages reports the same problem
    );
    return () => {
      live = false;
    };
  }, [id, version]);

  const ready = conversation !== null && messages !== null;
  // Follow new text, unless the user scrolled up to read. Starts at the newest message, whichever part was loaded last.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [ready, messages, approvals]);

  // Earlier messages appear above; what you were reading stays where it was.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && keep.current !== null) el.scrollTop = el.scrollHeight - keep.current;
    keep.current = null;
  }, [drawn]);

  if (error) {
    return (
      <div className="px-10 pt-10">
        <EmptyState title="Couldn't open this conversation" body={error} />
      </div>
    );
  }
  if (!conversation || !messages) return <div className="px-10 pt-10 text-muted">Loading…</div>;

  const c = conversation;
  const working = messages.some((m) => m.status === 'streaming');
  const account = accountFor(accounts, c.providerId, c.accountId);
  const sent = messages.filter((m) => m.role === 'user' && m.content).map((m) => m.content);
  const last = messages.at(-1);

  async function send(): Promise<void> {
    const content = draft.trim();
    if (!content && files.length === 0) return;
    const result = await attempt(() => call('conversations.send', { id, content, attachments: files.map((a) => a.id) }));
    if (!result) return; // The text stays in the box.
    setDraft('');
    setFiles([]);
    atBottom.current = true;
    setMessages((list) => {
      const known = new Set(list?.map((m) => m.id));
      return [...(list ?? []), ...[result.message, result.reply].filter((m) => !known.has(m.id))];
    });
    void refresh();
  }

  async function change(action: () => Promise<Conversation>) {
    const updated = await attempt(action);
    if (updated) {
      setConversation(updated);
      void refresh();
    }
  }

  const keepFiles = (added: Attachment[]) => {
    const room = MAX_ATTACHMENTS - files.length;
    if (added.length > room) toast(`A message can have up to ${MAX_ATTACHMENTS} files. The rest were left out.`, { tone: 'error' });
    setFiles((list) => [...list, ...added].slice(0, MAX_ATTACHMENTS));
  };

  async function pickFiles() {
    const added = await attempt(() => call('attachments.pick', { id }));
    if (added) keepFiles(added);
  }

  /** Pasted or dropped. */
  async function addFiles(chosen: File[]) {
    for (const file of chosen.slice(0, MAX_ATTACHMENTS)) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast(`“${file.name}” is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB. Put it in the project folder and write its name instead.`, { tone: 'error' });
        continue;
      }
      const added = await attempt(async () => call('attachments.add', { id, name: file.name || 'file', data: new Uint8Array(await file.arrayBuffer()) }));
      if (added) keepFiles([added]);
    }
  }

  function removeFile(a: Attachment) {
    setFiles((list) => list.filter((x) => x.id !== a.id));
    void call('attachments.remove', { id, attachmentId: a.id }).catch(() => undefined);
  }

  /** In a project: one more folder for this conversation. Otherwise the conversation moves into the project of that folder. */
  async function addFolder() {
    if (c.projectId) {
      const updated = await attempt(() => call('conversations.addFolder', { id }));
      if (!updated) return;
      setConversation(updated);
      toast(`Added “${updated.folders.at(-1)!.split(/[\\/]/).at(-1)}” to this conversation`);
    } else {
      const moved = await attempt(() => call('conversations.useFolder', { id }));
      if (moved) setConversation(moved);
    }
    await refresh();
  }

  /** Folders dropped from File Explorer: for this conversation, or the first one to work in if it has none yet. */
  async function addFolders(paths: string[]) {
    if (!c.projectId) {
      const moved = await attempt(() => call('conversations.useFolder', { id, path: paths[0]! }));
      if (moved) setConversation(moved);
      await refresh();
      return;
    }
    let updated: Conversation | undefined;
    for (const path of paths) updated = (await attempt(() => call('conversations.addFolder', { id, path }))) ?? updated;
    if (!updated) return;
    setConversation(updated);
    toast(paths.length === 1 ? `Added “${paths[0]!.split(/[\\/]/).at(-1)}” to this conversation` : `Added ${paths.length} folders to this conversation`);
  }

  async function compact() {
    setCompacting(true);
    await change(() => call('conversations.compact', { id }));
    setCompacting(false);
  }

  /** Choosing a default account clears the conversation's own choice, so it follows the default from then on. */
  const switchTo = (a: Account) => change(() => call('conversations.setAccount', { id, providerId: a.providerId, accountId: a.isDefault ? null : a.id }));

  async function pickAccount() {
    const others = accounts.filter((a) => a.id !== account?.id);
    if (others.length === 0) return navigate({ name: 'accounts' });
    const picked = await choose(
      'Continue with another account',
      others.map((a) => ({ id: a.id, label: accountName(a, accounts), detail: accountState(a) })),
    );
    if (!picked) return;
    await switchTo(others.find((a) => a.id === picked)!);
    setDraft((current) => current || 'Continue where you stopped.');
  }

  return (
    <div
      className="relative flex h-full flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        const entries = [...e.dataTransfer.items].map((i) => ({ file: i.getAsFile(), folder: i.webkitGetAsEntry()?.isDirectory === true }));
        const folders = droppedFolders(e.dataTransfer);
        if (folders.length > 0) void addFolders(folders);
        void addFiles(entries.flatMap((x) => (x.file && !x.folder ? [x.file] : [])));
      }}
    >
      {dropping && <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-[var(--radius-panel)] border-2 border-dashed border-accent bg-accent-soft/80 text-lead font-semibold">Drop files to add them to your message, or folders to add them to this conversation</div>}
      {!embedded && (
      <header className="flex h-12 flex-none items-center gap-3 border-b border-line px-5">
        <h1 className="min-w-0 flex-1 truncate text-lead font-semibold">{c.title}</h1>
        <Menu
          items={[
            { label: 'Rename…', icon: <Pencil size={14} />, onSelect: () => void actions.rename(c) },
            {
              label: c.pinned ? 'Unpin' : 'Pin to top',
              icon: c.pinned ? <PinOff size={14} /> : <Pin size={14} />,
              onSelect: () => void attempt(() => call('conversations.setPinned', { id, pinned: !c.pinned })).then(() => refresh()),
            },
            {
              label: 'Work in its own copy',
              detail: 'Other agents can then change this project at the same time. You decide what to bring in.',
              icon: <GitBranch size={14} />,
              disabled: working || !c.projectId || c.copyBranch !== null,
              onSelect: () => void change(() => call('conversations.createCopy', { id })),
            },
            { label: 'Move to project…', icon: <FolderInput size={14} />, disabled: working || c.copyBranch !== null, onSelect: () => void actions.move(c) },
            'separator',
            { label: 'Save as Markdown…', icon: <FileDown size={14} />, onSelect: () => void exportConversation(id, 'markdown') },
            { label: 'Save as PDF…', icon: <FileDown size={14} />, onSelect: () => void exportConversation(id, 'pdf') },
            'separator',
            { label: 'Delete', icon: <Trash2 size={14} />, danger: true, disabled: working, onSelect: () => void actions.trash(c) },
          ]}
          trigger={(toggle) => (
            <IconButton label="Conversation actions" onClick={toggle}>
              <MoreHorizontal size={16} />
            </IconButton>
          )}
        />
      </header>
      )}
      {c.copyBranch && <CopyBar conversation={c} working={working} onChanged={() => void refresh()} />}

      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (el.scrollTop < 400 && drawn < messages.length && keep.current === null) {
            keep.current = el.scrollHeight - el.scrollTop;
            setDrawn(drawn + AT_ONCE);
          }
        }}
      >
        <div className={`mx-auto flex w-full max-w-[760px] flex-col gap-5 ${embedded ? 'px-4 py-4' : 'px-8 py-8'}`}>
          {messages.length === 0 && (
            <div className="py-10">
              <h2 className="text-title font-semibold">{c.projectName ? `What should we work on in ${c.projectName}?` : 'What should we work on?'}</h2>
              <p className="mt-2 max-w-[60ch] text-muted">{introduction(c)}</p>
            </div>
          )}
          {messages.slice(-drawn).map((m) => (
            <MessageView
              key={m.id}
              m={m}
              projectId={c.copyBranch ? null : c.projectId} // the editor would open the project's version, not the copy's
              asking={m.status === 'streaming' && approvals.some((a) => a.conversationId === id)}
              footer={
                m === last && m.meta.error && m.status !== 'streaming' ? (
                  <ErrorCard
                    m={m}
                    others={accounts.length > 1}
                    waiting={c.resumeAt !== null}
                    onPickAccount={() => void pickAccount()}
                    onWait={() => void change(() => call('conversations.resumeAtReset', { id }))}
                    onContinue={() => setDraft('Continue where you stopped.')}
                    onAccounts={() => navigate({ name: 'accounts' })}
                    onRetry={() => setDraft(sent.at(-1) ?? '')}
                  />
                ) : null
              }
            />
          ))}
          {approvals
            .filter((a) => a.conversationId === id)
            .map((a) => (
              <ApprovalCard key={a.id} approval={a} />
            ))}
        </div>
      </div>

      <Composer
        compact={embedded}
        text={draft}
        onText={setDraft}
        onSend={send}
        files={files}
        onPickFiles={() => void pickFiles()}
        onAddFiles={(list) => void addFiles(list)}
        onRemoveFile={removeFile}
        onAddFolder={() => void addFolder()}
        onRemoveFolder={(path) => void change(() => call('conversations.removeFolder', { id, path }))}
        working={working}
        compacting={compacting}
        onStop={() => void attempt(() => call('conversations.stop', { id }))}
        history={sent}
        conversation={c}
        account={account}
        accounts={accounts}
        onCancelResume={() => void change(() => call('conversations.cancelResume', { id }))}
        onPermission={(permissionMode) => void change(() => call('conversations.setPermissionMode', { id, permissionMode }))}
        onAccount={(a) => void switchTo(a)}
        onModel={(model) => void change(() => call('conversations.setModel', { id, model }))}
        onEffort={(effort) => void change(() => call('conversations.setEffort', { id, effort }))}
        onCompact={() => void compact()}
      />
    </div>
  );
}

function introduction(c: Conversation): string {
  const ai = aiName(c.providerId);
  if (c.providerId === 'codex') return "Ask ChatGPT anything: questions, ideas, writing, plans. It only chats here and can't open your files, so add photos and files with + when it should see them.";
  if (!c.projectName) return `This conversation isn't in a project, so ${ai} can't see your files. Choose a folder below to work in, or add photos and files with +.`;
  return c.permissionMode === 'read-only'
    ? `${ai} works in the project folder and can only read for now. Choose Edit files below when you want it to make changes.`
    : c.permissionMode === 'ask-first'
      ? `${ai} works in the project folder and asks you before each change.`
      : c.permissionMode === 'auto'
        ? `${ai} works in the project folder and approves its own actions, after a safety check. You can undo a reply's file changes, but not what its commands did.`
        : `${ai} works in the project folder and can change the files in it. Choose Read only below to let it look without changing anything.`;
}
