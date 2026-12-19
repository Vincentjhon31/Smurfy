// The picture of a workflow: steps from top to bottom, with arrows for what waits for what.
// A dashed arrow on the right shows where work goes back to if a step fails.
import '@xyflow/react/dist/style.css';
import { Handle, MarkerType, Position, ReactFlow, Background, useReactFlow, type Edge, type Node, type NodeProps, type OnNodesChange } from '@xyflow/react';
import { Hand } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowLink, WorkflowRunStep, WorkflowStep } from '@shared/types';
import { mayLink, STEP_GAP, STEP_H, STEP_W } from '@shared/workflow';
import { permissions } from '@/lib/choices';
import { plural } from '@/lib/format';
import { useAi } from '@/stores/ai';
import { Lamp } from '@/components/ui';
import { describeState, kindIcons, stepStates } from './common';

export const START = 'start';
type StepNode = Node<{ step: WorkflowStep; state: WorkflowRunStep | null; broken: boolean; /** The name of the step that gets the work back. */ backTo: string | null }, 'step'>;
type StartNode = Node<{ text: string }, 'start'>;

const Step = memo(function Step({ data: { step: s, state, broken, backTo }, selected }: NodeProps<StepNode>) {
  const asking = useAi((a) => state?.conversationId != null && a.approvals.some((x) => x.conversationId === state.conversationId));
  const conditions = s.checks.length;
  const facts = s.kind === 'agent' ? [permissions[s.permissionMode].label, conditions > 0 && plural(conditions, 'condition')] : s.kind === 'command' ? ['Command', conditions > 0 && plural(conditions, 'condition')] : ['Waits for you'];
  return (
    <>
      <Handle type="target" position={Position.Top} id="in" />
      <div
        data-step={s.title}
        data-state={state?.state}
        className={`flex h-full w-full flex-col justify-center gap-0.5 rounded-[var(--radius-panel)] border bg-raised px-3 ${selected ? 'border-accent shadow-[0_0_0_1px_var(--accent)]' : broken ? 'border-attention' : 'border-line-strong'}`}
      >
        <span className="flex items-center gap-2">
          <span className="flex-none text-muted">{kindIcons[s.kind]}</span>
          <span className="min-w-0 flex-1 truncate font-semibold">{s.title}</span>
          {state ? <Lamp state={asking ? 'needs-you' : stepStates[state.state].lamp} /> : s.askFirst && <Hand size={13} className="flex-none text-attention" aria-label="Asks you before it starts" />}
        </span>
        <span className={`truncate text-small text-muted ${s.kind === 'command' ? 'font-mono' : ''}`}>{s.instructions.trim().split('\n')[0] || (s.kind === 'approval' ? 'Continue?' : 'Nothing written yet')}</span>
        <span className={`truncate text-caption ${state?.state === 'failed' ? 'text-danger' : 'text-faint'}`}>{state ? (asking ? 'Needs your answer' : describeState(state)) : [...facts, backTo && `or back to ${backTo}`].filter(Boolean).join(', ')}</span>
      </div>
      <Handle type="source" position={Position.Bottom} id="out" />
      <Handle type="source" position={Position.Right} id="back" isConnectable={false} className="invisible" />
      <Handle type="target" position={Position.Right} id="back-in" isConnectable={false} className="invisible" />
    </>
  );
});

const Start = memo(function Start({ data, selected }: NodeProps<StartNode>) {
  return (
    <>
      <div className={`flex h-full w-full items-center justify-center rounded-full border px-5 ${selected ? 'border-accent shadow-[0_0_0_1px_var(--accent)]' : 'border-line-strong'} bg-accent-soft`}>
        <span className="truncate font-medium text-accent-strong">{data.text}</span>
      </div>
      <Handle type="source" position={Position.Bottom} id="out" isConnectable={false} className="invisible" />
    </>
  );
});
const nodeTypes = { step: Step, start: Start };

interface FlowProps {
  steps: WorkflowStep[];
  links: WorkflowLink[];
  /** Set while a run is shown. The picture can't be changed then. */
  states: WorkflowRunStep[] | null;
  broken: Set<string>;
  requirement: string;
  selected: Set<string>;
  onSelect: (ids: Set<string>) => void;
  onMove?: (positions: Map<string, { x: number; y: number }>) => void;
  onConnect?: (source: string, target: string) => void;
}

const VIEW = { padding: '28px', maxZoom: 1, minZoom: 0.4 } as const;

export function Flow({ steps, links, states, broken, requirement, selected, onSelect, onMove, onConnect }: FlowProps) {
  const editable = onMove !== undefined;
  const made = useMemo((): (StepNode | StartNode)[] => {
    const size = { width: STEP_W, height: STEP_H, zIndex: 10 }; // above arrows that pass behind it
    const roots = steps.filter((s) => links.every((l) => l.target !== s.id));
    const top = Math.min(0, ...steps.map((s) => s.y));
    const middle = roots.length > 0 ? roots.reduce((sum, s) => sum + s.x, 0) / roots.length : 0;
    return [
      { id: START, type: 'start', position: { x: middle + 25, y: top - 38 - STEP_GAP }, width: STEP_W - 50, height: 38, data: { text: requirement.trim().split('\n')[0] || 'What you want' }, draggable: false, deletable: false },
      ...steps.map((s): StepNode => ({ id: s.id, type: 'step', position: { x: s.x, y: s.y }, ...size, data: { step: s, state: states?.find((x) => x.stepId === s.id) ?? null, broken: broken.has(s.id), backTo: s.onFail.then === 'back' ? (steps.find((x) => x.id === s.onFail.backTo)?.title ?? null) : null } })),
    ];
  }, [steps, links, states, broken, requirement]);

  // The library measures nodes and tracks drags in this copy; what is saved stays in `steps`.
  const [nodes, setNodes] = useState(made);
  useEffect(() => {
    setNodes((old) => made.map((n) => ({ ...old.find((o) => o.id === n.id), ...n, selected: selected.has(n.id) }) as StepNode | StartNode));
  }, [made, selected]);
  const onNodesChange: OnNodesChange<StepNode | StartNode> = useCallback((changes) => setNodes((n) => changes.applyTo(n)), []);

  // A step was added or removed: show the whole picture again.
  const flow = useReactFlow();
  const count = useRef(steps.length);
  useEffect(() => {
    if (count.current === steps.length) return;
    count.current = steps.length;
    const timer = setTimeout(() => void flow.fitView({ ...VIEW, duration: 200 }), 30);
    return () => clearTimeout(timer);
  }, [steps.length, flow]);

  const edges = useMemo((): Edge[] => {
    const stateOf = (id: string) => states?.find((s) => s.stepId === id)?.state;
    const roots = steps.filter((s) => links.every((l) => l.target !== s.id));
    const arrow = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--text-faint)' };
    return [
      ...roots.map((s): Edge => ({ id: `start-${s.id}`, source: START, target: s.id, sourceHandle: 'out', targetHandle: 'in', markerEnd: arrow, selectable: false, focusable: false, deletable: false })),
      ...links.map((l): Edge => ({ ...l, sourceHandle: 'out', targetHandle: 'in', markerEnd: arrow, selected: selected.has(l.id), animated: stateOf(l.target) === 'running' })),
      ...steps
        .filter((s) => s.onFail.then === 'back' && steps.some((x) => x.id === s.onFail.backTo))
        .sort((a, b) => a.y - b.y) // longer ones further out, so they don't cross
        .map((s, i): Edge => ({
          id: `back-${s.id}`,
          source: s.id,
          target: s.onFail.backTo!,
          sourceHandle: 'back',
          targetHandle: 'back-in',
          type: 'smoothstep',
          pathOptions: { offset: 24 + i * 20, borderRadius: 12 }, // beside each other
          markerEnd: { ...arrow, color: 'var(--attention)' },
          style: { stroke: 'var(--attention)', strokeDasharray: '5 5' },
          animated: stateOf(s.id) === 'returning',
          selectable: false,
          focusable: false,
          deletable: false,
        }) as Edge),
    ];
  }, [steps, links, states, selected]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}
      onNodeClick={(e, n) => {
        if (!e.shiftKey || !editable) return onSelect(new Set([n.id]));
        const next = new Set(selected);
        if (!next.delete(n.id)) next.add(n.id);
        onSelect(next);
      }}
      onEdgeClick={(_e, edge) => editable && links.some((l) => l.id === edge.id) && onSelect(new Set([edge.id]))}
      onPaneClick={() => onSelect(new Set())}
      onNodeDragStop={(_e, _n, dragged) => onMove?.(new Map(dragged.filter((n) => n.id !== START).map((n) => [n.id, n.position])))}
      onConnect={(c) => onConnect?.(c.source, c.target)}
      isValidConnection={(c) => c.source !== START && c.target !== START && mayLink(c.source, c.target, links)}
      defaultEdgeOptions={{ type: 'default' }}
      nodesDraggable={editable}
      nodesConnectable={editable}
      connectionRadius={40}
      zIndexMode="manual" // otherwise the arrows of a selected step cover other steps
      fitView
      fitViewOptions={VIEW}
      minZoom={0.2}
      maxZoom={1.6}
      panOnScroll
      zoomOnDoubleClick={false}
      deleteKeyCode={null}
      selectionKeyCode={null}
      multiSelectionKeyCode={null}
    >
      <Background gap={24} size={1.4} color="var(--line-strong)" />
    </ReactFlow>
  );
}
