import { Download, FolderOpen, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { modeFor, type EditorChoice, type PermissionMode, type ProviderId, type SavedPrompt, type ThemePreference } from '@shared/types';
import { call } from '@/lib/api';
import { fullTime } from '@/lib/format';
import { useAi, useDefaultProvider } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { Button, IconButton } from '@/components/ui';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-6 first:border-t-0 first:pt-2">
      <h2 className="mb-4 text-lead font-semibold">{title}</h2>
      <div className="flex flex-col gap-5">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[220px_1fr] items-start gap-6">
      <div>
        <div className="font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-small text-muted">{hint}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[var(--radius-control)] border border-line bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded-[5px] px-3 text-small font-medium transition-colors ${value === o.value ? 'bg-raised text-text shadow-[0_1px_2px_rgb(0_0_0/0.08)]' : 'text-muted hover:text-text'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const editorLabels: Record<EditorChoice, string> = { vscode: 'VS Code', cursor: 'Cursor', system: "Windows' default app" };

export function SettingsPage() {
  const settings = useApp((s) => s.settings);
  const info = useApp((s) => s.info);
  const update = useApp((s) => s.updateSettings);
  const allProviders = useAi((s) => s.providers);
  const defaultProvider = useDefaultProvider();
  if (!settings || !info) return null;

  const providers = (allProviders ?? []).filter((p) => p.accounts.length > 0);
  const editors: EditorChoice[] = Array.from(new Set<EditorChoice>([...info.editorsAvailable, settings.editor]));

  return (
    <div className="mx-auto w-full max-w-[800px] px-10 pt-10 pb-16">
      <h1 className="mb-6 text-display font-semibold tracking-[-0.015em]">Settings</h1>

      <Section title="Appearance">
        <Row label="Theme" hint="System follows Windows' light or dark mode.">
          <Segmented<ThemePreference>
            label="Theme"
            value={settings.theme}
            onChange={(theme) => void update({ theme })}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Projects">
        <Row label="Open projects in" hint="Used by Open in editor and by clicking a file in the side panel.">
          <Segmented<EditorChoice>
            label="Editor"
            value={settings.editor}
            onChange={(editor) => void update({ editor })}
            options={editors.map((e) => ({ value: e, label: editorLabels[e] }))}
          />
          {!info.editorsAvailable.includes(settings.editor) && (
            <p className="mt-2 text-small text-attention">{editorLabels[settings.editor]} isn't installed on this computer.</p>
          )}
        </Row>
      </Section>

      <Section title="New conversations">
        {providers.length > 1 && (
          <Row label="Use" hint="Each conversation can change this from its message box, and so can each step of a workflow.">
            <Segmented<ProviderId> label="AI for new conversations" value={defaultProvider} onChange={(p) => void update({ defaultProvider: p })} options={providers.map((p) => ({ value: p.id, label: p.name }))} />
          </Row>
        )}
        <Row label="Start with" hint="Each conversation can change this from its message box.">
          <Segmented<PermissionMode>
            label="Default permission"
            value={modeFor(defaultProvider, settings.defaultPermissionMode)}
            onChange={(defaultPermissionMode) => void update({ defaultPermissionMode })}
            options={[
              { value: 'read-only', label: 'Read only' },
              { value: 'ask-first', label: 'Ask first' },
              { value: 'edit-files', label: 'Edit files' },
              ...(defaultProvider === 'claude-code' ? [{ value: 'auto' as const, label: 'Auto' }] : []),
            ]}
          />
        </Row>
      </Section>

      <Section title="Saved prompts">
        <SavedPrompts prompts={settings.savedPrompts} onChange={(savedPrompts) => void update({ savedPrompts })} />
      </Section>

      <Section title="Your data">
        <Row label="Data folder" hint="Conversations, projects and settings are stored here, on this computer only.">
          <div className="flex items-center gap-3">
            <code className="selectable min-w-0 flex-1 truncate font-mono text-small text-muted" title={info.dataFolder}>
              {info.dataFolder}
            </code>
            <Button size="sm" icon={<FolderOpen size={14} />} onClick={() => void attempt(() => call('app.openDataFolder'))}>
              Open
            </Button>
          </div>
        </Row>
        <Row label="Copies of the database" hint="One a day, and one before every upgrade. Kept in the data folder.">
          <BackupRow at={info.lastBackupAt} />
        </Row>
        <Row label="Database">
          <code className="selectable block truncate font-mono text-small text-muted" title={info.databaseFile}>
            {info.databaseFile}
          </code>
          <p className="mt-1 text-small text-faint">Schema {info.schemaVersion}</p>
        </Row>
      </Section>

      <Section title="Updates">
        <UpdateRow />
      </Section>

      <Section title="About">
        <Row label="Smurfy">
          <p className="text-muted">Version {info.version}</p>
          <p className="mt-1 text-small text-faint">
            Electron {info.electron}, Chromium {info.chrome}, Node {info.node}, {info.platform}
          </p>
          <button type="button" onClick={() => void attempt(() => call('app.openLicenses'))} className="mt-2 text-small text-accent-strong hover:underline">
            Licenses of the software in Smurfy
          </button>
        </Row>
      </Section>
    </div>
  );
}

function BackupRow({ at }: { at: number | null }) {
  const [latest, setLatest] = useState(at);
  const [busy, setBusy] = useState(false);
  async function copy() {
    setBusy(true);
    const made = await attempt(() => call('app.backup'));
    setBusy(false);
    if (!made) return;
    setLatest(made.at);
    useApp.setState((s) => ({ info: s.info && { ...s.info, lastBackupAt: made.at } }));
  }
  return (
    <div className="flex items-center gap-3">
      <span className="flex-1 text-muted">{latest ? `Last one ${fullTime(latest)}` : 'None yet. The first is made a minute after Smurfy starts.'}</span>
      <Button size="sm" disabled={busy} onClick={() => void copy()}>
        Copy now
      </Button>
    </div>
  );
}

function UpdateRow() {
  const update = useApp((s) => s.update);
  const version = useApp((s) => s.info?.version);
  const checkUpdates = useApp((s) => s.settings?.checkUpdates ?? true);
  const { updateSettings } = useApp.getState();
  if (!update) return null;
  if (update.phase === 'off') {
    return (
      <Row label={`Version ${version}`}>
        <p className="text-muted">This copy of Smurfy was built without an update address, so it can't look for new versions. Install a newer one by running its installer.</p>
      </Row>
    );
  }
  const { phase, percent, message } = update;
  return (
    <>
      <Row label={phase === 'available' || phase === 'downloading' || phase === 'ready' ? `Version ${update.version}` : `Version ${version}`} hint={update.checkedAt ? `Checked ${fullTime(update.checkedAt)}` : undefined}>
        <div className="flex flex-col items-start gap-2.5">
          <p className={phase === 'error' || message ? 'text-danger' : 'text-muted'} role="status">
            {message ?? { idle: update.checkedAt ? 'You have the newest version.' : 'Not checked yet.', checking: 'Checking…', available: `You have ${version}.`, downloading: `Downloading, ${percent}%`, ready: 'Downloaded. Smurfy closes, installs it, and opens again by itself. That takes a minute or two.', error: 'That did not work.' }[phase]}
          </p>
          {update.notes && phase !== 'idle' && (
            <div className="prose-msg selectable w-full rounded-[var(--radius-control)] bg-sunken px-3 py-2">
              <Markdown>{update.notes}</Markdown>
            </div>
          )}
          {phase === 'available' ? (
            <Button variant="primary" size="sm" icon={<Download size={13} />} onClick={() => void attempt(() => call('updates.download'))}>
              Download
            </Button>
          ) : phase === 'ready' ? (
            <Button variant="primary" size="sm" icon={<RotateCcw size={13} />} onClick={() => void attempt(() => call('updates.install'))}>
              Restart and update
            </Button>
          ) : (
            <Button size="sm" disabled={phase === 'checking' || phase === 'downloading'} onClick={() => void attempt(() => call('updates.check'))}>
              Check for updates
            </Button>
          )}
        </div>
      </Row>
      <Row label="Look by itself" hint="Asks the update server for its newest version, a few times a day. Nothing is downloaded until you say so.">
        <Segmented<'on' | 'off'>
          label="Look for updates by itself"
          value={checkUpdates ? 'on' : 'off'}
          onChange={(v) => void updateSettings({ checkUpdates: v === 'on' })}
          options={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
        />
      </Row>
    </>
  );
}

/** Messages written often. Each is saved when you leave its field. */
function SavedPrompts({ prompts, onChange }: { prompts: SavedPrompt[]; onChange: (prompts: SavedPrompt[]) => void }) {
  const change = (id: string, patch: Partial<SavedPrompt>) => onChange(prompts.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-small text-muted">Put one in the message box with the bookmark next to +. To save a new one, write it there and choose Save this message as a prompt.</p>
      {prompts.map((p) => (
        <div key={p.id} className="rounded-[var(--radius-panel)] border border-line bg-raised p-3">
          <div className="mb-2 flex items-center gap-2">
            <input
              defaultValue={p.title}
              aria-label="Name"
              maxLength={100}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== p.title && change(p.id, { title: e.target.value.trim() })}
              className="h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 font-medium outline-none focus:border-accent"
            />
            <IconButton label={`Delete “${p.title}”`} onClick={() => onChange(prompts.filter((x) => x.id !== p.id))}>
              <Trash2 size={15} />
            </IconButton>
          </div>
          <textarea
            defaultValue={p.text}
            aria-label={`Text of “${p.title}”`}
            rows={3}
            maxLength={20_000}
            onBlur={(e) => e.target.value.trim() && e.target.value !== p.text && change(p.id, { text: e.target.value })}
            className="block w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-2 text-small outline-none focus:border-accent"
          />
        </div>
      ))}
      <div>
        <Button icon={<Plus size={15} />} onClick={() => onChange([...prompts, { id: crypto.randomUUID(), title: 'New prompt', text: 'Review this for security problems, and explain each one simply.' }])}>
          Add a prompt
        </Button>
      </div>
    </div>
  );
}
