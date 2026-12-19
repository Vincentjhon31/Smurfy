// Dialogs (prompt, confirm, link a project) and toasts. One of each can be open at a time.
import { Check, FolderOpen, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { call } from '@/lib/api';
import { CHOSE_BROWSE, useApp } from '@/stores/app';
import { Button, IconButton } from './ui';

export function DialogFrame({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-[16vh]" onMouseDown={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-[min(460px,92vw)] rounded-[var(--radius-panel)] border border-line bg-raised p-5 shadow-float"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-title font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function DialogHost() {
  const dialog = useApp((s) => s.dialog);
  const closeDialog = useApp((s) => s.closeDialog);
  if (!dialog) return null;

  if (dialog.kind === 'prompt') {
    return (
      <PromptDialog
        title={dialog.title}
        label={dialog.label}
        initial={dialog.initial}
        confirmLabel={dialog.confirmLabel}
        onDone={(value) => {
          closeDialog();
          dialog.resolve(value);
        }}
      />
    );
  }
  if (dialog.kind === 'confirm') {
    const done = (ok: boolean) => {
      closeDialog();
      dialog.resolve(ok);
    };
    return (
      <DialogFrame title={dialog.title} onClose={() => done(false)}>
        <p className="text-muted">{dialog.body}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => done(false)}>
            Cancel
          </Button>
          <Button variant={dialog.danger ? 'danger' : 'primary'} autoFocus onClick={() => done(true)}>
            {dialog.confirmLabel}
          </Button>
        </div>
      </DialogFrame>
    );
  }
  if (dialog.kind === 'choose') {
    const done = (id: string | null) => {
      closeDialog();
      dialog.resolve(id);
    };
    return (
      <DialogFrame title={dialog.title} onClose={() => done(null)}>
        <ul className="-mx-2 flex max-h-[50vh] flex-col overflow-y-auto">
          {dialog.options.map((o, i) => (
            <li key={o.id}>
              <button
                type="button"
                autoFocus={i === 0}
                onClick={() => done(o.id)}
                className="flex w-full items-center gap-3 rounded-[var(--radius-control)] px-2 py-2 text-left hover:bg-hover focus:bg-hover focus:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-text">{o.label}</span>
                  {o.detail && <span className="block truncate font-mono text-caption text-faint">{o.detail}</span>}
                </span>
                {o.current && <Check size={15} className="text-accent" aria-label="Current" />}
              </button>
            </li>
          ))}
        </ul>
        <div className={`mt-4 flex gap-2 ${dialog.browse ? 'justify-between' : 'justify-end'}`}>
          {dialog.browse && (
            <Button icon={<FolderOpen size={15} />} autoFocus={dialog.options.length === 0} onClick={() => done(CHOSE_BROWSE)}>
              {dialog.browse}
            </Button>
          )}
          <Button variant="ghost" onClick={() => done(null)}>
            Cancel
          </Button>
        </div>
      </DialogFrame>
    );
  }
  return (
    <NewProjectDialog
      onDone={(project) => {
        closeDialog();
        dialog.resolve(project);
      }}
    />
  );
}

function PromptDialog({ title, label, initial, confirmLabel, onDone }: { title: string; label: string; initial: string; confirmLabel: string; onDone: (v: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onDone(value.trim());
  };
  return (
    <DialogFrame title={title} onClose={() => onDone(null)}>
      <form onSubmit={submit}>
        <label className="mb-1.5 block text-small text-muted" htmlFor="prompt-input">
          {label}
        </label>
        <input
          id="prompt-input"
          autoFocus
          onFocus={(e) => e.target.select()}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={200}
          className="h-9 w-full rounded-[var(--radius-control)] border border-line bg-surface px-2.5 outline-none focus:border-accent"
        />
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <button type="submit" disabled={!value.trim()} className="h-8 rounded-[var(--radius-control)] bg-accent px-3 font-medium text-on-accent hover:bg-accent-strong disabled:opacity-45">
            {confirmLabel}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

function NewProjectDialog({ onDone }: { onDone: (p: Awaited<ReturnType<typeof call<'projects.create'>>> | null) => void }) {
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { refresh, toast } = useApp.getState();

  async function pick() {
    const picked = await call('projects.pickFolder').catch((e: Error) => {
      setError(e.message);
      return null;
    });
    if (!picked) return;
    setFolder(picked.path);
    if (!nameTouched) setName(picked.suggestedName);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const project = await call('projects.create', { name: name.trim(), rootPath: folder.trim() });
      await refresh();
      toast(`Linked “${project.name}”`);
      onDone(project);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogFrame title="Link a project folder" onClose={() => onDone(null)}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-small text-muted">Smurfy links to the folder where it is. Nothing is copied or moved. Only link folders you trust: a project can bring settings that run programs when an agent works in it.</p>
        <div>
          <label className="mb-1.5 block text-small text-muted" htmlFor="project-folder">
            Folder
          </label>
          <div className="flex gap-2">
            <input
              id="project-folder"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder="D:\Projects\website"
              className="h-9 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 font-mono text-small outline-none focus:border-accent"
            />
            <Button icon={<FolderOpen size={15} />} onClick={pick} autoFocus>
              Browse…
            </Button>
          </div>
        </div>
        <div>
          <label className="mb-1.5 block text-small text-muted" htmlFor="project-name">
            Name
          </label>
          <input
            id="project-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            maxLength={200}
            className="h-9 w-full rounded-[var(--radius-control)] border border-line bg-surface px-2.5 outline-none focus:border-accent"
          />
        </div>
        {error && (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-small text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <button
            type="submit"
            disabled={busy || !folder.trim() || !name.trim()}
            className="h-8 rounded-[var(--radius-control)] bg-accent px-3 font-medium text-on-accent hover:bg-accent-strong disabled:opacity-45"
          >
            Link project
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

export function ToastHost() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <div aria-live="polite" className="pointer-events-none fixed top-12 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          data-toast
          role={t.tone === 'error' ? 'alert' : 'status'}
          className={`pointer-events-auto flex max-w-[560px] items-center gap-3 rounded-[var(--radius-control)] border px-3 py-2 shadow-float ${t.tone === 'error' ? 'border-danger/40 bg-danger-soft text-danger' : 'border-line bg-raised text-text'}`}
        >
          <span className="text-body">{t.message}</span>
          {t.action && (
            <button
              type="button"
              onClick={() => {
                dismiss(t.id);
                void t.action?.run();
              }}
              className="font-semibold text-accent-strong hover:underline"
            >
              {t.action.label}
            </button>
          )}
          <IconButton label="Dismiss" size="sm" onClick={() => dismiss(t.id)}>
            <X size={13} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}
