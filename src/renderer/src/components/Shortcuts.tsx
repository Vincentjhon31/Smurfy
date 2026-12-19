// Ctrl+/: every keyboard shortcut and mouse trick in one place.
import { X } from 'lucide-react';
import { useEffect } from 'react';
import { useApp } from '@/stores/app';
import { IconButton, Kbd } from './ui';

const GROUPS: [title: string, rows: [keys: string[], what: string][]][] = [
  [
    'Anywhere',
    [
      [['Ctrl', 'K'], 'Search conversations and projects, or run a command'],
      [['Ctrl', 'P'], 'Go to a file of the current project'],
      [['Ctrl', 'N'], 'New conversation'],
      [['Ctrl', 'B'], 'Collapse or expand the sidebar'],
      [['Ctrl', 'Shift', 'B'], 'Show or hide the side panel'],
      [['Ctrl', 'Shift', 'E'], 'Files'],
      [['Ctrl', 'Shift', 'G'], 'Changes'],
      [['Ctrl', 'Shift', 'T'], 'Terminal'],
      [['Ctrl', 'Shift', 'L'], 'Browser'],
      [['Ctrl', '\\'], 'Split view'],
      [['Ctrl', ','], 'Settings'],
      [['Alt', '←'], 'Back'],
      [['Ctrl', '/'], 'These shortcuts'],
    ],
  ],
  [
    'In the message box',
    [
      [['Enter'], 'Send'],
      [['Shift', 'Enter'], 'New line'],
      [['↑'], 'Your last message again, when the box is empty'],
      [['Ctrl', 'U'], 'Add photos or files'],
      [['Ctrl', 'V'], 'Paste a screenshot'],
    ],
  ],
  [
    'On a canvas',
    [
      [['Double-click'], 'New conversation there'],
      [['Delete'], 'Take the selected cards off the canvas'],
      [['Ctrl', 'Z'], 'Undo'],
      [['Ctrl', 'Y'], 'Redo'],
      [['Ctrl', 'G'], 'Group the selected cards'],
      [['Ctrl', 'A'], 'Select everything'],
      [['F'], 'Focus on the selected cards'],
      [['Ctrl', '0'], 'Back to 100%'],
      [['Space', 'Drag'], 'Move around'],
      [['Ctrl', 'Wheel'], 'Zoom'],
    ],
  ],
  [
    'With the mouse',
    [
      [['Right-click'], 'What you can do with a project, conversation, file or card'],
      [['Ctrl', 'Click'], 'Open to the side, in the sidebar'],
      [['Drag'], 'A folder from File Explorer onto the sidebar, a canvas or a conversation'],
    ],
  ],
];

export function Shortcuts() {
  const close = () => useApp.getState().setOverlay(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/30 pt-[8vh]" onMouseDown={close}>
      <div
        role="dialog"
        aria-label="Keyboard shortcuts"
        className="flex h-fit max-h-[84vh] w-[min(760px,94vw)] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-raised shadow-float"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-title font-semibold">Keyboard shortcuts</h2>
          <IconButton label="Close" size="sm" onClick={close} autoFocus>
            <X size={14} />
          </IconButton>
        </header>
        <div className="grid gap-x-8 gap-y-5 overflow-y-auto px-5 py-4 md:grid-cols-2">
          {GROUPS.map(([title, rows]) => (
            <section key={title}>
              <h3 className="mb-1.5 text-small font-semibold text-muted">{title}</h3>
              <dl>
                {rows.map(([keys, what]) => (
                  <div key={what} className="flex items-baseline justify-between gap-4 border-b border-line py-1.5 last:border-b-0">
                    <dt className="text-small text-text">{what}</dt>
                    <dd className="flex flex-none gap-1">
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
