// Everything about one step: what it does, when it counts as done, and what happens if it isn't.
import { Trash2 } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { modeFor, type Effort, type PermissionMode, type ProviderId, type StepCheck, type WorkflowLink, type WorkflowStep } from '@shared/types';
import { before, CHECKS, inOrder } from '@shared/workflow';
import { effortNames, effortsFor, permissionsFor } from '@/lib/choices';
import { plural } from '@/lib/format';
import { accountName, aiName, useAccounts, useDefaultProvider, useModels } from '@/stores/ai';
import { IconButton } from '@/components/ui';

const box = 'w-full rounded-[var(--radius-control)] border border-line bg-raised px-2.5 text-body outline-none placeholder:text-faint focus:border-accent';
const permissionTexts: Record<PermissionMode, string> = {
  'read-only': 'Read only',
  'ask-first': 'Ask me before every change',
  'edit-files': 'Edit files, ask about other commands',
  auto: "Auto: approve by itself, after Claude's safety check",
};
const checkNames: Record<StepCheck['type'], string> = {
  confirmed: 'The agent confirms that it is complete',
  changes: 'Files were changed',
  contains: 'The result contains a text',
  file: 'A file exists',
  approval: 'I approve the result',
};
const emptyCheck: Record<StepCheck['type'], StepCheck> = { confirmed: { type: 'confirmed' }, changes: { type: 'changes' }, contains: { type: 'contains', text: '' }, file: { type: 'file', path: '' }, approval: { type: 'approval' } };

export function StepEditor({ step: s, steps, links, onChange, onRemove }: { step: WorkflowStep; steps: WorkflowStep[]; links: WorkflowLink[]; onChange: (patch: Partial<WorkflowStep>) => void; onRemove: () => void }) {
  // ChatGPT only chats in Smurfy: it can't say that a step is done, so it can't do steps.
  const all = useAccounts();
  const accounts = all.filter((a) => a.providerId !== 'codex');
  const usual = useDefaultProvider();
  const fallback = usual === 'codex' ? (accounts[0]?.providerId ?? 'claude-code') : usual;
  const own = accounts.find((a) => a.id === s.accountId);
  const providerId = own?.providerId ?? s.providerId ?? fallback;
  const models = useModels(providerId);
  const efforts = effortsFor(models, s.model);
  const providers = [...new Set(accounts.map((a) => a.providerId))];
  const earlierIds = before(s.id, links);
  const earlier = inOrder(steps, links).filter((x) => earlierIds.has(x.id) && x.kind !== 'approval');
  const fail = s.onFail;
  const setFail = (patch: Partial<WorkflowStep['onFail']>) => onChange({ onFail: { ...fail, ...patch } });

  return (
    <div className="flex flex-col gap-5 p-4">
      <div className="flex items-end gap-1.5">
        <Field label="Name">{(id) => <input id={id} value={s.title} maxLength={200} onChange={(e) => onChange({ title: e.target.value })} onBlur={() => !s.title.trim() && onChange({ title: 'Step' })} className={`${box} h-8 font-medium`} />}</Field>
        <IconButton label="Remove this step" onClick={onRemove}>
          <Trash2 size={15} />
        </IconButton>
      </div>

      {s.kind === 'command' ? (
        <Field label="Command" hint="Runs in the project folder, exactly as written. It passes if it ends with code 0.">
          {(id) => <textarea id={id} value={s.instructions} onChange={(e) => onChange({ instructions: e.target.value.replace(/\n/g, ' ') })} rows={2} spellCheck={false} placeholder="npm test" className={`${box} resize-none py-2 font-mono text-small`} />}
        </Field>
      ) : (
        <Field
          label={s.kind === 'agent' ? 'What this agent does' : 'What you decide here'}
          hint={s.kind === 'agent' ? 'It also gets what you want, and the reports of the steps before it.' : 'The workflow waits until you answer.'}
        >
          {(id) => <textarea id={id} value={s.instructions} maxLength={20000} onChange={(e) => onChange({ instructions: e.target.value })} rows={s.kind === 'agent' ? 8 : 3} placeholder={s.kind === 'agent' ? 'Write the API endpoints for the wishlist, with validation.' : 'Is this ready to go live?'} className={`${box} resize-y py-2 leading-5`} />}
        </Field>
      )}

      {s.kind === 'agent' && (
        <>
          <Field label="It may">
            {(id) => <Select id={id} value={s.permissionMode} onChange={(v) => onChange({ permissionMode: v as PermissionMode })} options={permissionsFor(providerId).map((m): [string, string] => [m, permissionTexts[m]])} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Account">
              {(id) => (
                <Select
                  id={id}
                  value={s.accountId ?? s.providerId ?? ''}
                  onChange={(v) => {
                    const account = accounts.find((a) => a.id === v);
                    const next = account?.providerId ?? (v || null);
                    // A model of another provider means nothing to this one.
                    onChange({ accountId: account?.id ?? null, providerId: next as ProviderId | null, ...((next ?? fallback) !== providerId ? { model: null, effort: null, permissionMode: modeFor(next ?? fallback, s.permissionMode) } : {}) });
                  }}
                  options={[['', 'Default account'], ...(providers.length > 1 ? providers.map((p): [string, string] => [p, `${aiName(p)}, default account`]) : []), ...accounts.map((a): [string, string] => [a.id, accountName(a, accounts)]), ...(s.accountId && !accounts.some((a) => a.id === s.accountId) ? [[s.accountId, 'Removed account'] as [string, string]] : [])]}
                />
              )}
            </Field>
            <Field label="Model">{(id) => <Select id={id} value={s.model ?? ''} onChange={(v) => onChange({ model: v || null, ...(v ? { providerId } : {}), ...(s.effort && !effortsFor(models, v || null).includes(s.effort) ? { effort: null } : {}) })} options={[['', 'Default model'], ...models.map((m): [string, string] => [m.id, m.label])]} />}</Field>
          </div>
          {(efforts.length > 0 || s.effort) && (
            <Field label="Effort" hint="How long the model thinks. More is slower and uses more of your plan.">
              {(id) => <Select id={id} value={s.effort ?? ''} onChange={(v) => onChange({ effort: (v || null) as Effort | null })} options={[['', "The model's default"], ...efforts.map((e): [string, string] => [e, effortNames[e].label])]} />}
            </Field>
          )}
        </>
      )}

      {s.kind !== 'approval' && (
        <>
          <Tick checked={s.askFirst} onChange={(askFirst) => onChange({ askFirst })} label="Ask me before it starts" />

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-small font-semibold text-muted">It counts as done when</legend>
            {s.kind === 'command' && <p className="text-small text-muted">The command ends with code 0, and:</p>}
            {CHECKS[s.kind].map((type) => {
              const check = s.checks.find((c) => c.type === type);
              // Kept in the order they are checked in, your approval last.
              const set = (next: StepCheck | null) => onChange({ checks: CHECKS[s.kind].flatMap((t) => (t === type ? (next ?? []) : (s.checks.find((c) => c.type === t) ?? []))) });
              return (
                <div key={type}>
                  <Tick checked={check !== undefined} onChange={(on) => set(on ? emptyCheck[type] : null)} label={checkNames[type]} />
                  {check?.type === 'contains' && <input value={check.text} maxLength={500} onChange={(e) => set({ type: 'contains', text: e.target.value })} aria-label="Text it must contain" placeholder="All tests passed" className={`${box} mt-1.5 ml-6 h-7 w-[calc(100%-1.5rem)] text-small`} />}
                  {check?.type === 'file' && <input value={check.path} maxLength={1000} onChange={(e) => set({ type: 'file', path: e.target.value })} aria-label="File that must exist" placeholder="docs/plan.md" spellCheck={false} className={`${box} mt-1.5 ml-6 h-7 w-[calc(100%-1.5rem)] font-mono text-small`} />}
                </div>
              );
            })}
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-small font-semibold text-muted">If it isn't done</legend>
            <Select label="Try again" value={String(fail.retries)} onChange={(v) => setFail({ retries: Number(v) })} options={[0, 1, 2, 3, 4, 5].map((n) => [String(n), n === 0 ? "Don't try again" : `Try again, up to ${n === 1 ? 'once' : `${n} times`}`])} />
            <FailSelect then={fail.then} word="Then" canGoBack={earlier.length > 0} onChange={(then) => setFail({ then, ...(then === 'back' && !earlierIds.has(fail.backTo ?? '') ? { backTo: earlier.at(-1)!.id } : {}) })} />
            {fail.then === 'back' && <BackTo fail={fail} earlier={earlier} onChange={setFail} limit />}
          </fieldset>
          {s.kind === 'command' && (
            <Field label="Longest time">
              {(id) => <Select id={id} value={String(s.timeoutMinutes)} onChange={(v) => onChange({ timeoutMinutes: Number(v) })} options={[...new Set([1, 5, 10, 30, 60, 240, s.timeoutMinutes])].sort((a, b) => a - b).map((n) => [String(n), plural(n, 'minute')])} />}
            </Field>
          )}
        </>
      )}
      {s.kind === 'approval' && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-small font-semibold text-muted">If you ask for changes</legend>
          <Select
            label="If you ask for changes"
            value={fail.then === 'back' ? 'back' : 'stop'}
            onChange={(v) => setFail(v === 'back' ? { then: 'back', backTo: earlierIds.has(fail.backTo ?? '') ? fail.backTo : (earlier.at(-1)?.id ?? null) } : { then: 'stop' })}
            options={[['stop', 'You can only approve or stop'], ...(earlier.length > 0 || fail.then === 'back' ? [['back', 'Send the work back to an earlier step'] as [string, string]] : [])]}
          />
          {fail.then === 'back' && <BackTo fail={fail} earlier={earlier} onChange={setFail} />}
        </fieldset>
      )}
    </div>
  );
}

function FailSelect({ then, word, canGoBack, onChange }: { then: WorkflowStep['onFail']['then']; word: string; canGoBack: boolean; onChange: (then: WorkflowStep['onFail']['then']) => void }) {
  return (
    <Select
      label={word}
      value={then}
      onChange={(v) => onChange(v as WorkflowStep['onFail']['then'])}
      options={[['stop', 'Then stop the workflow'], ['continue', 'Then go on anyway'], ...(canGoBack || then === 'back' ? [['back', 'Then send the work back to an earlier step'] as [string, string]] : [])]}
    />
  );
}

function BackTo({ fail, earlier, onChange, limit = false }: { fail: WorkflowStep['onFail']; earlier: WorkflowStep[]; onChange: (patch: Partial<WorkflowStep['onFail']>) => void; limit?: boolean }) {
  return (
    <div className={`grid gap-2 ${limit ? 'grid-cols-[1fr_auto]' : ''}`}>
      <Select label="Send it back to" value={fail.backTo ?? ''} onChange={(backTo) => onChange({ backTo })} options={[...(earlier.some((x) => x.id === fail.backTo) ? [] : [[fail.backTo ?? '', 'Choose a step'] as [string, string]]), ...earlier.map((x): [string, string] => [x.id, x.title])]} />
      {limit && <Select label="How often" value={String(fail.backTimes)} onChange={(v) => onChange({ backTimes: Number(v) })} options={[1, 2, 3, 4, 5].map((n) => [String(n), n === 1 ? 'once' : `${n} times`])} />}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="mb-1.5 block text-small font-semibold text-muted">
        {label}
      </label>
      {children(id)}
      {hint && <p className="mt-1.5 text-small text-faint">{hint}</p>}
    </div>
  );
}

function Select({ id, label, value, options, onChange }: { id?: string; label?: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`${box} h-8 min-w-0 px-2`}>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
}

function Tick({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <label className="flex items-start gap-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-[3px] size-3.5 flex-none accent-[var(--accent)]" />
      <span>{label}</span>
    </label>
  );
}
