// Focus: a few cards of a canvas fill the window, side by side, each fully usable. Esc goes back.
import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useCanvases, openCanvas, updateCard } from '@/stores/canvas';
import { useApp } from '@/stores/app';
import type { CardNode } from '@/lib/canvasModel';
import { NoteBody } from '@/components/canvas/cards';
import { Button, EmptyState, IconButton } from '@/components/ui';
import { ConversationPage } from './ConversationPage';
import { ProjectPage } from './ProjectPage';

export function FocusPage({ canvasId, cards }: { canvasId: string; cards: string[] }) {
  const doc = useCanvases((s) => s.open[canvasId]);
  const [error, setError] = useState<string | null>(null);
  const { navigate } = useApp.getState();
  const back = () => navigate({ name: 'canvas', id: canvasId });

  useEffect(() => void openCanvas(canvasId).catch((e: Error) => setError(e.message)), [canvasId]);

  const shown = cards.map((id) => doc?.nodes.find((n) => n.id === id)).filter((n): n is CardNode => n !== undefined && n.type !== 'frame');
  const columns = shown.length <= 3 ? shown.length : Math.ceil(Math.sqrt(shown.length));

  return (
    <div
      className="flex h-full flex-col bg-bg"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof HTMLTextAreaElement && e.target.value)) back();
      }}
    >
      <header className="flex h-10 flex-none items-center gap-2 px-3">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={back} title="Esc">
          Back to {doc ? `“${doc.canvas.name}”` : 'the canvas'}
        </Button>
      </header>
      {error || (doc && shown.length === 0) ? (
        <div className="px-10">
          <EmptyState title="Nothing to focus on" body={error ?? 'These cards are no longer on the canvas.'} />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-2 px-2 pb-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: 'minmax(0, 1fr)' }}>
          {shown.map((n) => (
            <section key={n.id} aria-label="Focused card" className="relative min-h-0 overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface">
              {shown.length > 1 && n.type !== 'conversation' && (
                <div className="absolute top-1.5 right-1.5 z-10">
                  <IconButton label="Leave out of this focus" size="sm" onClick={() => navigate({ name: 'focus', canvasId, cards: cards.filter((id) => id !== n.id) })}>
                    <X size={13} />
                  </IconButton>
                </div>
              )}
              {n.type === 'conversation' && n.data.refId ? (
                <ConversationPage id={n.data.refId} />
              ) : n.type === 'project' && n.data.refId ? (
                <div className="h-full overflow-y-auto">
                  <ProjectPage id={n.data.refId} />
                </div>
              ) : (
                <NoteBody content={n.data.content} editing onChange={(content) => updateCard(canvasId, n.id, { content })} onDone={back} />
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
