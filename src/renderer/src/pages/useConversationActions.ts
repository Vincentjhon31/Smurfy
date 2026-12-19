// Rename, move, delete and restore, with the dialogs and toasts they need. Shared by every place that lists conversations.
import type { Conversation } from '@shared/types';
import { call } from '@/lib/api';
import { attempt, useApp } from '@/stores/app';

export const useConversationActions = conversationActions;

export function conversationActions() {
  const { prompt, confirm, choose, refresh, toast, navigate } = useApp.getState();

  return {
    async rename(c: Conversation) {
      const title = await prompt({ title: 'Rename conversation', label: 'Name', initial: c.title, confirmLabel: 'Rename' });
      if (!title || title === c.title) return;
      if (await attempt(() => call('conversations.rename', { id: c.id, title }))) await refresh();
    },

    async move(c: Conversation) {
      const projects = useApp.getState().projects;
      const picked = await choose('Move to project', [
        { id: 'none', label: 'Not in a project', current: c.projectId === null },
        ...projects.map((p) => ({ id: p.id, label: p.name, detail: p.rootPath, current: p.id === c.projectId })),
      ]);
      if (!picked) return;
      const target = picked === 'none' ? null : (projects.find((p) => p.id === picked) ?? null);
      if ((target?.id ?? null) === c.projectId) return;
      if (await attempt(() => call('conversations.move', { id: c.id, projectId: target?.id ?? null }))) {
        await refresh();
        toast(target ? `Moved to “${target.name}”` : 'Moved out of its project');
      }
    },

    async trash(c: Conversation) {
      const done = await attempt(() => call('conversations.trash', { id: c.id }));
      if (!done) return;
      await refresh();
      const route = useApp.getState().route;
      if (route.name === 'conversation' && route.id === c.id) {
        navigate(c.projectId ? { name: 'project', id: c.projectId } : { name: 'home' });
      }
      toast(`Deleted “${c.title}”`, {
        action: {
          label: 'Undo',
          run: async () => {
            if (await attempt(() => call('conversations.restore', { id: c.id }))) await refresh();
          },
        },
      });
    },

    async restore(c: Conversation) {
      if (await attempt(() => call('conversations.restore', { id: c.id }))) {
        await refresh();
        toast(`Restored “${c.title}”`, { action: { label: 'Open', run: () => navigate({ name: 'conversation', id: c.id }) } });
      }
    },

    async purge(c: Conversation) {
      const ok = await confirm({
        title: 'Delete permanently?',
        body: `“${c.title}” and its ${c.messageCount} messages will be deleted${c.copyBranch ? ', and so will its separate copy of the project with any changes you have not brought in' : ''}. This can't be undone.`,
        confirmLabel: 'Delete permanently',
        danger: true,
      });
      if (!ok) return;
      const purged = await attempt(async () => {
        await call('conversations.purge', { id: c.id });
        return true;
      });
      if (purged) {
        await refresh();
        toast(`Permanently deleted “${c.title}”`);
      }
    },
  };
}
