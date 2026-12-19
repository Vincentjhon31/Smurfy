// The names of what a conversation can be set to: what it may do, and how long the model thinks.
import { EFFORTS, modeFor, type Effort, type ModelOption, type PermissionMode } from '@shared/types';

export const permissions: Record<PermissionMode, { label: string; detail: string }> = {
  'read-only': { label: 'Read only', detail: 'Reads files and searches the web. Has no tools that change anything.' },
  'ask-first': { label: 'Ask first', detail: 'Asks you before every change and every command that could do something.' },
  'edit-files': { label: 'Edit files', detail: 'Changes files in the project folder and runs harmless commands by itself. Asks you before anything else.' },
  auto: { label: 'Auto', detail: "Approves by itself. Claude's own safety check looks at each action and refuses the risky ones. It can be wrong, so use it for work you can undo." },
};

/** What a provider can offer. Auto needs a safety check of its own. ChatGPT only talks. */
export const permissionsFor = (providerId: string): PermissionMode[] => (Object.keys(permissions) as PermissionMode[]).filter((m) => modeFor(providerId, m) === m);

/** ChatGPT has no tools at all here, so Read only would promise too much. */
export const chatOnly = { label: 'Chat only', detail: "ChatGPT only talks here. It can't open, change or run anything on your computer. Files you attach go along with your message." };

/** How a conversation's permission is named, for its provider. */
export const permissionOf = (providerId: string, mode: PermissionMode) => (providerId === 'codex' ? chatOnly : permissions[mode]);

export const effortNames: Record<Effort, { label: string; detail?: string }> = {
  none: { label: 'No thinking', detail: 'Answers at once.' },
  minimal: { label: 'Minimal' },
  low: { label: 'Low', detail: 'Quick and light. For small questions and edits.' },
  medium: { label: 'Medium', detail: 'For everyday work.' },
  high: { label: 'High', detail: 'Checks itself more. For tricky changes.' },
  xhigh: { label: 'Extra high', detail: 'For hard problems. Slower, and uses more of your plan.' },
  max: { label: 'Max', detail: 'As long as it takes. Uses the most of your plan.' },
};

/** The efforts to choose from. For the default model, which isn't known beforehand, those that nearly every model has. */
export function effortsFor(models: ModelOption[], model: string | null): Effort[] {
  const own = models.find((m) => m.id === model)?.efforts;
  if (own) return own;
  const current = models.filter((m) => !m.older && m.efforts?.length);
  return EFFORTS.filter((e) => ['low', 'medium', 'high'].includes(e) || (current.length > 0 && current.every((m) => m.efforts!.includes(e))));
}
