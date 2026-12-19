import { Database } from 'lucide-react';
import { plural } from '@/lib/format';
import { useAi } from '@/stores/ai';
import { useApp } from '@/stores/app';
import { RunningProgramsButton } from './RunningPrograms';
import { Lamp } from './ui';

export function StatusBar() {
  const recent = useApp((s) => s.recent);
  const projects = useApp((s) => s.projects);
  const info = useApp((s) => s.info);
  const providers = useAi((s) => s.providers);
  const asking = useAi((s) => s.approvals.length);
  const update = useApp((s) => s.update);
  const navigate = useApp((s) => s.navigate);
  const working = recent.filter((c) => c.status === 'working').length;

  return (
    <footer className="flex h-7 flex-none items-center gap-5 border-t border-line px-3 text-caption text-muted">
      <span className="flex items-center gap-2">
        <Lamp state={working > 0 ? 'working' : 'off'} />
        {working > 0 ? `${plural(working, 'agent')} working` : 'No agents working'}
      </span>
      {asking > 0 && (
        <button type="button" onClick={() => navigate({ name: 'agents' })} className="flex items-center gap-2 font-medium text-attention hover:underline">
          <Lamp state="needs-you" />
          {plural(asking, 'question')} for you
        </button>
      )}
      <RunningProgramsButton />
      {/* One that isn't installed is only worth a word if there is no other. */}
      {providers
        ?.filter((p) => p.installation.state !== 'missing' || providers.every((x) => x.installation.state === 'missing'))
        .map((p) => {
          const connected = p.accounts.filter((a) => a.status === 'connected').length;
          return <span key={p.id}>{p.installation.state !== 'ready' ? `${p.name} not ready` : connected > 0 ? `${p.name}: ${plural(connected, 'account')} connected` : `${p.name}: no account connected`}</span>;
        })}
      <span className="flex-1" />
      <span>
        {plural(projects.length, 'project')}, {plural(recent.length, 'conversation')}
      </span>
      {info && (
        <span className="flex items-center gap-1.5" title={info.databaseFile}>
          <Database size={12} />
          Saved locally
        </span>
      )}
      {update && ['available', 'downloading', 'ready'].includes(update.phase) ? (
        <button type="button" onClick={() => useApp.setState({ updateOpen: true })} className="font-medium text-accent-strong hover:underline">
          {update.phase === 'ready' ? 'Restart to update' : update.phase === 'downloading' ? `Downloading ${update.percent}%` : `Version ${update.version} is available`}
        </button>
      ) : (
        info && <span className="text-faint">v{info.version}</span>
      )}
    </footer>
  );
}
