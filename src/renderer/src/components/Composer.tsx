// The message box, with what the next message uses: permission, account, model and effort.
import { ArrowUp, Bookmark, BookmarkPlus, Clock, Cpu, Folder, FolderPlus, Gauge, Paperclip, Plus, Settings2, ShieldCheck, Square, UserRound, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { Account, Attachment, Conversation, Effort, PermissionMode } from '@shared/types';
import { effortNames, effortsFor, permissionOf, permissionsFor } from '@/lib/choices';
import { accountName, aiName, useAi, useModels } from '@/stores/ai';
import { call } from '@/lib/api';
import { futureTime, plural } from '@/lib/format';
import { attempt, useApp } from '@/stores/app';
import { Attachments } from './Attachments';
import { ContextMeter } from './ContextMeter';
import { Button, IconButton, Menu, type MenuItem } from './ui';

/** One line on whether an account can be used right now. */
export function accountState(a: Account): string {
  if (a.limitedUntil) return `Limit reached until ${futureTime(a.limitedUntil)}`;
  if (a.status !== 'connected') return a.status === 'signed-out' ? 'Signed out' : 'Not checked yet';
  return a.identity ?? 'Signed in';
}

interface ComposerProps {
  /** Less space around it, inside a canvas card. */
  compact?: boolean;
  text: string;
  onText: (text: string) => void;
  onSend: () => Promise<void>;
  /** Added to the next message, but not sent yet. */
  files: Attachment[];
  onPickFiles: () => void;
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (a: Attachment) => void;
  onAddFolder: () => void;
  /** Takes a folder out of this conversation's own list. */
  onRemoveFolder: (path: string) => void;
  working: boolean;
  /** The AI is summarizing the conversation to make room. */
  compacting: boolean;
  onStop: () => void;
  /** What the user sent before, oldest first. */
  history: string[];
  conversation: Conversation;
  account: Account | undefined;
  accounts: Account[];
  onCancelResume: () => void;
  onPermission: (mode: PermissionMode) => void;
  onAccount: (account: Account) => void;
  onModel: (model: string | null) => void;
  onEffort: (effort: Effort | null) => void;
  onCompact: () => void;
}

export function Composer({ compact = false, text, onText, onSend, files, onPickFiles, onAddFiles, onRemoveFile, onAddFolder, onRemoveFolder, working: replying, compacting, onStop, history, conversation: c, account, accounts, onCancelResume, onPermission, onAccount, onModel, onEffort, onCompact }: ComposerProps) {
  const working = replying || compacting;
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const models = useModels(c.providerId);
  const ai = aiName(c.providerId);
  /** ChatGPT only talks here: no folders, no tools. */
  const chatting = c.providerId === 'codex';
  const loaded = useAi((s) => s.providers !== null);
  const navigate = useApp((s) => s.navigate);
  const project = useApp((s) => s.projects.find((p) => p.id === c.projectId));
  const signedOut = !account || account.status === 'signed-out';

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  useEffect(() => ref.current?.focus(), []);

  const empty = !text.trim() && files.length === 0;
  async function submit() {
    if (empty || busy || working) return;
    setBusy(true);
    await onSend();
    setBusy(false);
    ref.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key.toLowerCase() === 'u' && e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      onPickFiles();
    } else if (e.key === 'ArrowUp' && text === '' && history.length > 0) {
      e.preventDefault();
      onText(history.at(-1) ?? '');
    }
  }

  /** A screenshot or copied files. Copied text with a picture of itself, as Excel and Word give, stays text. */
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = [...e.clipboardData.files];
    if (pasted.length === 0 || e.clipboardData.types.includes('text/plain')) return;
    e.preventDefault();
    onAddFiles(pasted);
  }

  const addItems: MenuItem[] = [
    { label: 'Add photos or files…', detail: 'You can also drop them here or paste a screenshot.', icon: <Paperclip size={14} />, onSelect: onPickFiles },
    {
      label: 'Add a folder…',
      detail: chatting
        ? "ChatGPT only chats here, so it can't work in a folder. Attach the files instead."
        : project
          ? `Any folder this conversation needs. ${ai} may use one outside ${project.name}, and is told about one inside it.`
          : `${ai} then works in that folder.`,
      icon: <FolderPlus size={14} />,
      disabled: working || chatting,
      onSelect: onAddFolder,
    },
  ];
  const folderItems: (MenuItem | 'separator')[] = project
    ? [
        { label: 'Add a folder to this conversation…', icon: <FolderPlus size={14} />, disabled: working, onSelect: onAddFolder },
        { label: 'Go to the project', icon: <Folder size={14} />, onSelect: () => navigate({ name: 'project', id: project.id }) },
        'separator',
        ...[project.rootPath, ...project.folders].map((path, i) => ({ label: folderName(path), detail: path, onSelect: () => void attempt(() => call('projects.openFolder', { id: project.id, ...(i > 0 ? { path } : {}) })) })),
      ]
    : [];

  const saved = useApp((s) => s.settings?.savedPrompts ?? []);
  async function saveAsPrompt() {
    const { prompt, settings, updateSettings, toast } = useApp.getState();
    const title = await prompt({ title: 'Save as a prompt', label: 'Name', initial: text.trim().split('\n')[0]!.slice(0, 60), confirmLabel: 'Save' });
    if (!title || !settings) return;
    await updateSettings({ savedPrompts: [...settings.savedPrompts, { id: crypto.randomUUID(), title, text: text.trim() }] });
    toast(`Saved “${title}”. Find it under the bookmark.`);
  }
  const promptItems: (MenuItem | 'separator')[] = [
    ...saved.map((p) => ({
      label: p.title,
      icon: <Bookmark size={14} />,
      onSelect: () => {
        onText(text.trim() ? `${text.trimEnd()}\n\n${p.text}` : p.text);
        requestAnimationFrame(() => ref.current?.focus());
      },
    })),
    ...(saved.length > 0 ? (['separator'] as const) : []),
    { label: 'Save this message as a prompt…', icon: <BookmarkPlus size={14} />, disabled: !text.trim(), onSelect: () => void saveAsPrompt() },
    { label: 'Manage saved prompts…', icon: <Settings2 size={14} />, onSelect: () => navigate({ name: 'settings' }) },
  ];

  const permissionItems: MenuItem[] = permissionsFor(c.providerId).map((mode) => ({
    ...permissionOf(c.providerId, mode),
    checked: mode === c.permissionMode,
    onSelect: () => onPermission(mode),
  }));
  const accountItems: (MenuItem | 'separator')[] = [
    // Choosing the default account clears the conversation's own choice, so it follows the default from then on.
    ...accounts.map((a) => ({ label: accountName(a, accounts), detail: accountState(a), checked: a.id === account?.id, onSelect: () => onAccount(a) })),
    'separator',
    { label: 'Manage accounts…', onSelect: () => navigate({ name: 'accounts' }) },
  ];
  const asMenu = (list: typeof models): MenuItem[] => list.map((m) => ({ label: m.label, detail: m.detail, checked: c.model === m.id, onSelect: () => onModel(m.id) }));
  const older = models.filter((m) => m.older);
  const modelItems: (MenuItem | 'separator')[] = [
    { label: 'Default model', detail: `${ai}'s own choice for your plan`, checked: c.model === null, onSelect: () => onModel(null) },
    ...asMenu(models.filter((m) => !m.older)),
    ...(older.length > 0 ? ['separator' as const, ...asMenu(older).map((m) => ({ ...m, detail: 'Earlier version' }))] : []),
  ];
  const efforts = effortsFor(models, c.model);
  const effortItems: MenuItem[] = [
    { label: 'Default effort', detail: "The model's own setting", checked: c.effort === null, onSelect: () => onEffort(null) },
    ...efforts.map((e) => ({ ...effortNames[e], checked: c.effort === e, onSelect: () => onEffort(e) })),
  ];

  return (
    <div className={`flex-none ${compact ? 'px-2.5 pb-2.5' : 'px-8 pb-3'}`}>
      <div className="mx-auto w-full max-w-[760px]">
        {loaded && signedOut && (
          <div className="mb-2 flex items-center gap-3 rounded-[var(--radius-control)] bg-attention-soft px-3.5 py-2">
            <p className="flex-1 text-small">{account ? `“${account.label}” is signed out.` : `Connect a ${ai} account to get replies.`}</p>
            <Button size="sm" onClick={() => navigate({ name: 'accounts' })}>
              Open Accounts
            </Button>
          </div>
        )}
        {c.resumeAt !== null && (
          <div className="mb-2 flex items-center gap-2.5 rounded-[var(--radius-control)] bg-accent-soft px-3.5 py-2" role="status">
            <Clock size={14} className="flex-none text-accent-strong" />
            <p className="flex-1 text-small">
              Continues {futureTime(c.resumeAt)} on “{account?.label}”, if Smurfy is open. Otherwise when you next open it.
            </p>
            <Button size="sm" variant="ghost" onClick={onCancelResume}>
              Cancel
            </Button>
          </div>
        )}
        <div className="rounded-[var(--radius-panel)] border border-line bg-raised focus-within:border-line-strong">
          {files.length > 0 && (
            <div className="px-3.5 pt-3">
              <Attachments conversationId={c.id} items={files} onRemove={onRemoveFile} />
            </div>
          )}
          <textarea
            ref={ref}
            value={text}
            onChange={(e) => onText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            rows={1}
            placeholder={compacting ? `${ai} is summarizing the conversation to make room.` : working ? `${ai} is working. You can write your next message.` : 'Write a message'}
            aria-label="Message"
            title="Enter sends. Shift Enter starts a new line."
            className="block max-h-60 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 leading-[21px] outline-none placeholder:text-faint"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            <Menu
              align="start"
              side="top"
              items={addItems}
              trigger={(toggle) => (
                <IconButton label="Add photos, files or a folder" onClick={toggle} className="size-7 flex-none">
                  <Plus size={16} />
                </IconButton>
              )}
            />
            <Menu
              align="start"
              side="top"
              items={promptItems}
              trigger={(toggle) => (
                <IconButton label="Saved prompts" onClick={toggle} className="size-7 flex-none">
                  <Bookmark size={15} />
                </IconButton>
              )}
            />
            <Picker icon={<ShieldCheck size={13} />} label={permissionOf(c.providerId, c.permissionMode).label} title={permissionOf(c.providerId, c.permissionMode).detail} items={permissionItems} />
            <Picker icon={<UserRound size={13} />} label={account ? accountName(account, accounts) : 'No account'} title="The account this conversation uses" items={accountItems} disabled={working} small={compact} />
            <Picker icon={<Cpu size={13} />} label={models.find((m) => m.id === c.model)?.label ?? c.model ?? 'Default model'} title="The model for your next message" items={modelItems} small={compact} />
            {(efforts.length > 0 || c.effort) && (
              <Picker icon={<Gauge size={13} />} label={c.effort ? effortNames[c.effort].label : 'Default effort'} title="How long the model thinks before it answers. More effort is slower and uses more of your plan." items={effortItems} small={compact} />
            )}
            <span className="flex-1" />
            <ContextMeter conversation={c} accountId={account?.id} working={working} onCompact={onCompact} />
            {working ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop"
                title="Stop"
                className="flex size-7 flex-none items-center justify-center rounded-[var(--radius-control)] bg-sunken text-text hover:bg-line"
              >
                <Square size={11} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void submit()}
                disabled={empty || busy}
                aria-label="Send"
                title="Send"
                className="flex size-7 flex-none items-center justify-center rounded-[var(--radius-control)] bg-accent text-on-accent hover:bg-accent-strong disabled:bg-sunken disabled:text-faint"
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </div>
        {!compact && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1 px-2">
            {project ? (
              <>
                <div className="min-w-0">
                  <Picker icon={<Folder size={13} />} label={project.folders.length > 0 ? `${project.name} and ${plural(project.folders.length, 'more folder')}` : project.name} title="The folders of this project" items={folderItems} wide />
                </div>
                {c.folders.map((path) => (
                  <span key={path} title={`${path}\nAdded to this conversation`} className="group/folder inline-flex h-7 max-w-56 items-center gap-1.5 rounded-[var(--radius-control)] pr-0.5 pl-2 text-small text-muted hover:bg-hover">
                    <FolderPlus size={13} className="flex-none" />
                    <span className="truncate">{folderName(path)}</span>
                    <button
                      type="button"
                      aria-label={`Take ${folderName(path)} out of this conversation`}
                      title="Take it out of this conversation. The folder itself is kept."
                      disabled={working}
                      onClick={() => onRemoveFolder(path)}
                      className="flex size-5 flex-none items-center justify-center rounded-[var(--radius-tag)] opacity-60 hover:bg-hover hover:text-text hover:opacity-100 disabled:opacity-30"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </>
            ) : chatting ? (
              <span className="inline-flex h-7 items-center px-2 text-small text-faint">Just asking. ChatGPT can't open anything on your computer, so attach what it should see.</span>
            ) : (
              <Button size="sm" variant="ghost" icon={<FolderPlus size={13} />} disabled={working} onClick={onAddFolder} title={`${ai} can only work with your files in a folder you choose.`}>
                Choose a folder to work in
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const folderName = (path: string) => path.split(/[\\/]+/).filter(Boolean).at(-1) ?? path;

function Picker({ icon, label, title, items, disabled, wide, small }: { icon: ReactNode; label: string; title: string; items: (MenuItem | 'separator')[]; disabled?: boolean; wide?: boolean; /** Only the icon, where there is little room. */ small?: boolean }) {
  return (
    <Menu
      align="start"
      side="top"
      items={items}
      trigger={(toggle) => (
        <button
          type="button"
          onClick={toggle}
          title={small ? `${label}. ${title}` : title}
          aria-label={small ? label : undefined}
          disabled={disabled}
          className={`flex h-7 w-full ${wide ? 'max-w-80' : 'max-w-44'} min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-small text-muted hover:bg-hover hover:text-text disabled:opacity-50 disabled:hover:bg-transparent`}
        >
          <span className="flex-none">{icon}</span>
          {!small && <span className="truncate">{label}</span>}
        </button>
      )}
    />
  );
}
