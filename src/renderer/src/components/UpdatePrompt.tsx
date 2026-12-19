// The window that offers a new version of Smurfy. It opens by itself when one is found: Download now, or Later.
// Download now shows the progress, then restarts into the new version. If the window was hidden meanwhile, it opens
// again to ask first. Later waits for the next start; until then the status bar says a new version is there.
import { Download, RotateCcw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import Markdown from 'react-markdown';
import { call } from '@/lib/api';
import { attempt, useApp } from '@/stores/app';
import { DialogFrame } from './Overlays';
import { Button } from './ui';

export function UpdatePrompt() {
  const update = useApp((s) => s.update);
  const open = useApp((s) => s.updateOpen);
  const current = useApp((s) => s.info?.version);
  /** The version already offered, so Later means later. */
  const offered = useRef<string | null>(null);
  /** Download now was chosen and the window stayed open: install as soon as the download is checked. */
  const installWhenReady = useRef(false);

  useEffect(() => {
    if (!update) return;
    const show = () => useApp.setState({ updateOpen: true });
    if (update.phase === 'available') {
      installWhenReady.current = false; // also after a download that failed
      if (update.version !== offered.current) {
        offered.current = update.version;
        show();
      }
    } else if (update.phase === 'ready') {
      if (installWhenReady.current && useApp.getState().updateOpen) {
        installWhenReady.current = false;
        void attempt(() => call('updates.install')); // asks first if agents are still working
      } else {
        show();
      }
    }
  }, [update]);

  if (!open || !update || !['available', 'downloading', 'ready'].includes(update.phase)) return null;
  const hide = () => {
    installWhenReady.current = false;
    useApp.setState({ updateOpen: false });
  };
  const install = () => void attempt(() => call('updates.install'));
  const { phase, version, percent, message, notes } = update;

  if (phase === 'downloading') {
    return (
      <DialogFrame title={`Downloading Smurfy ${version}`} onClose={hide}>
        <div role="progressbar" aria-label="Download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2.5 text-muted" role="status">
          {percent}%. {installWhenReady.current ? 'When it is done, Smurfy restarts into the new version by itself.' : 'When it is done, you are asked to restart.'}
        </p>
        <div className="mt-5 flex justify-end">
          <Button variant="ghost" onClick={hide}>
            Hide
          </Button>
        </div>
      </DialogFrame>
    );
  }

  if (phase === 'ready') {
    return (
      <DialogFrame title={`Smurfy ${version} is ready`} onClose={hide}>
        <p className="text-muted">Downloaded and checked. Smurfy closes, installs it and opens again by itself, in a minute or two. Your conversations and settings stay as they are.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={hide}>
            Later
          </Button>
          <Button variant="primary" autoFocus icon={<RotateCcw size={14} />} onClick={install}>
            Restart now
          </Button>
        </div>
      </DialogFrame>
    );
  }

  return (
    <DialogFrame title={`Smurfy ${version} is available`} onClose={hide}>
      <p className="text-muted">
        You have {current}. {notes ? 'What is new:' : 'Smurfy restarts into the new version when the download is done.'}
      </p>
      {notes && (
        <div className="prose-msg selectable mt-3 max-h-[40vh] overflow-y-auto rounded-[var(--radius-control)] bg-sunken px-3 py-2">
          <Markdown>{notes}</Markdown>
        </div>
      )}
      {message && (
        <p className="mt-3 text-danger" role="alert">
          {message}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" title="You are asked again the next time Smurfy starts" onClick={hide}>
          Later
        </Button>
        <Button
          variant="primary"
          autoFocus
          icon={<Download size={14} />}
          onClick={() => {
            installWhenReady.current = true;
            void attempt(() => call('updates.download'));
          }}
        >
          Download now
        </Button>
      </div>
    </DialogFrame>
  );
}
