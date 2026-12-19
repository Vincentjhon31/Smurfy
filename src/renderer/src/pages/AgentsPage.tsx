// Every agent at a glance: who needs an answer, who is working, and who finished.
import { GitBranch, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentInfo, AgentState } from '@shared/types';
import { call, on } from '@/lib/api';
import { permissions } from '@/lib/choices';
import { relativeTime } from '@/lib/format';
import { useAi } from '@/stores/ai';
import { attempt, useApp } from '@/stores/app';
import { useWorkflows } from '@/stores/workflows';
import { ApprovalCard } from '@/components/Approvals';
import { QuestionCard } from '@/components/workflow/common';
import { EmptyState, IconButton, Lamp, Tag, type LampState } from '@/components/ui';

const states: Record<AgentState, { label: string; lamp: LampState }> = {
  idle: { label: 'Idle', lamp: 'off' },
  initializing: { label: 'Starting', lamp: 'working' },
  working: { label: 'Working', lamp: 'working' },
  waiting: { label: 'Waiting', lamp: 'needs-you' },
  completed: { label: 'Completed', lamp: 'done' },
  failed: { label: 'Failed', lamp: 'failed' },
  paused: { label: 'Paused', lamp: 'off' },
};
const isRunning = (a: AgentInfo) => a.state === 'initializing' || a.state === 'working' || a.state === 'waiting';

export function AgentsPage() {
  const version = useApp((s) => s.version);
  const navigate = useApp((s) => s.navigate);
  const approvals = useAi((s) => s.approvals);
  const questions = useWorkflows((s) => s.questions);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);

  useEffect(() => {
    const load = () => void call('agents.list').then(setAgents, () => setAgents([]));
    load();
    const stops = [on('agents.changed', load), on('approvals.changed', load)];
    return () => stops.forEach((stop) => stop());
  }, [version]);

  const open = (id: string) => navigate({ name: 'conversation', id });
  const running = agents?.filter(isRunning) ?? [];
  const recent = agents?.filter((a) => !isRunning(a)) ?? [];

  return (
    <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-16">
      <h1 className="text-display font-semibold tracking-[-0.015em]">Agents</h1>
      <p className="mt-1.5 max-w-[68ch] text-muted">
        Every conversation is an agent, and any number can work at once. To let several change the same project, give each its own copy from the menu of its conversation.
      </p>

      {approvals.length + questions.length > 0 && (
        <section className="mt-8" aria-labelledby="needs-you">
          <h2 id="needs-you" className="mb-2 text-small font-semibold text-attention">
            Waiting for your answer
          </h2>
          <div className="flex flex-col gap-3">
            {approvals.map((a) => (
              <ApprovalCard key={a.id} approval={a} onOpen={() => open(a.conversationId)} />
            ))}
            {questions.map((q) => (
              <QuestionCard key={`${q.runId}-${q.stepId}`} question={q} onOpen={() => navigate({ name: 'workflow', id: q.workflowId })} />
            ))}
          </div>
        </section>
      )}

      {agents === null ? (
        <p className="mt-8 text-muted">Loading…</p>
      ) : agents.length === 0 ? (
        <EmptyState title="No agents have worked in the last three days" body="Send a message in any conversation, and it appears here." />
      ) : (
        <>
          <AgentGroup title="Now" agents={running} empty="No agent is working." onOpen={open} />
          {recent.length > 0 && <AgentGroup title="Last three days" agents={recent} empty="" onOpen={open} />}
        </>
      )}
    </div>
  );
}

function AgentGroup({ title, agents, empty, onOpen }: { title: string; agents: AgentInfo[]; empty: string; onOpen: (id: string) => void }) {
  return (
    <section className="mt-8">
      <h2 className="mb-2 text-small font-semibold text-muted">{title}</h2>
      {agents.length === 0 ? (
        <p className="text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-raised">
          {agents.map((a) => (
            <AgentRow key={a.conversationId} agent={a} onOpen={() => onOpen(a.conversationId)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AgentRow({ agent: a, onOpen }: { agent: AgentInfo; onOpen: () => void }) {
  const parent = useApp((s) => s.recent.find((c) => c.id === a.parentId)?.title);
  const { label, lamp } = states[a.state];
  const active = a.state === 'initializing' || a.state === 'working' || (a.state === 'waiting' && a.step === 'Waiting for your answer');
  return (
    <li aria-label={a.title} className="flex items-center gap-3 px-3 hover:bg-hover">
      <Lamp state={lamp} />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 flex-col py-2.5 text-left">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{a.title}</span>
          {a.projectName && <Tag>{a.projectName}</Tag>}
          {a.copyBranch && (
            <span title="Works in its own copy" className="flex-none text-faint">
              <GitBranch size={13} aria-label="Works in its own copy" />
            </span>
          )}
        </span>
        <span className="truncate text-small text-muted">{a.step ?? (parent ? `Task from “${parent}”` : `${permissions[a.permissionMode].label}${a.accountLabel ? `, ${a.accountLabel}` : ''}`)}</span>
      </button>
      <span className="flex-none text-right text-caption text-faint">
        <span className="text-muted">{label}</span>
        <br />
        {relativeTime(a.updatedAt)}
      </span>
      {active ? (
        <IconButton label={`Stop ${a.title}`} size="sm" onClick={() => void attempt(() => call('conversations.stop', { id: a.conversationId }))}>
          <Square size={11} fill="currentColor" />
        </IconButton>
      ) : (
        <span className="w-6" />
      )}
    </li>
  );
}
