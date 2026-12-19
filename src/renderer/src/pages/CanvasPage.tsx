// The infinite canvas.
// Wheel: move around. Ctrl + wheel or pinch: zoom. Drag on empty space: select. Space + drag, or the middle button: move around.
import '@xyflow/react/dist/style.css';
import {
  Background,
  ConnectionMode,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useViewportStore,
  type Connection,
  type Edge,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import { Columns2, ExternalLink, Focus, FolderGit2, FolderOpen, Group, Maximize, MessageSquare, MessageSquarePlus, Pencil, Plus, Redo2, StickyNote, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { AgentTask, CanvasColor } from '@shared/types';
import { call, droppedFolders, on } from '@/lib/api';
import { linkFolders } from '@/lib/menus';
import { DRAG_TYPE, regroup, type CardNode } from '@/lib/canvasModel';
import { attempt, CHOSE_BROWSE, useApp, type Route } from '@/stores/app';
import { addCard, change, follow, groupCards, openCanvas, redo, remember, removeCards, saveSoon, undo, updateCard, useCanvases, type NewCard } from '@/stores/canvas';
import { CanvasContext, cardTypes, tints } from '@/components/canvas/cards';
import { showContextMenu } from '@/components/ContextMenu';
import { EmptyState, IconButton, Menu, type MenuEntry } from '@/components/ui';

export function CanvasPage({ id }: { id: string }) {
  const loaded = useCanvases((s) => s.open[id] !== undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void openCanvas(id).catch((e: Error) => setError(e.message)), [id]);
  if (error) {
    return (
      <div className="px-10 pt-10">
        <EmptyState title="Couldn't open this canvas" body={error} />
      </div>
    );
  }
  if (!loaded) return null;
  return (
    <ReactFlowProvider>
      <CanvasView id={id} />
    </ReactFlowProvider>
  );
}

const typing = (target: EventTarget) => target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]') !== null;

function CanvasView({ id }: { id: string }) {
  const doc = useCanvases((s) => s.open[id]!);
  const { nodes, edges, canvas } = doc;
  const flow = useReactFlow<CardNode>();
  const root = useRef<HTMLDivElement>(null);
  const [openId, setOpen] = useState<string | null>(null);
  const { navigate, openSide, choose, refresh, prompt, toast } = useApp.getState();
  const selected = nodes.filter((n) => n.selected);
  const selectedEdges = edges.filter((e) => e.selected);

  const context = useMemo(() => ({ canvasId: id, openId, setOpen }), [id, openId]);

  // ---- Changes made on the canvas -----------------------------------------------------------------------------
  const onNodesChange: OnNodesChange<CardNode> = useCallback(
    (changes) => {
      follow(id, (c) => ({ nodes: changes.applyTo(c.nodes) }));
      // The end of a resize, or a move with the arrow keys, which has no drag to end it.
      if (changes.toArray().some((c) => (c.type === 'dimensions' && c.resizing === false) || (c.type === 'position' && c.dragging === false))) saveSoon(id);
    },
    [id],
  );
  const onEdgesChange: OnEdgesChange = useCallback((changes) => follow(id, (c) => ({ edges: changes.applyTo(c.edges) })), [id]);
  const onConnect = useCallback(
    (c: Connection) => {
      if (c.source === c.target) return;
      change(id, ({ edges: list }) => ({
        edges: list.some((e) => e.source === c.source && e.target === c.target) ? list : [...list, { id: crypto.randomUUID(), source: c.source, target: c.target, sourceHandle: c.sourceHandle, targetHandle: c.targetHandle }],
      }));
    },
    [id],
  );
  const onDragStop = useCallback(
    (_e: unknown, _n: unknown, dragged: CardNode[]) => {
      follow(id, (c) => ({ nodes: regroup(c.nodes, new Set(dragged.map((n) => n.id))) }));
      saveSoon(id);
    },
    [id],
  );
  const start = useCallback(() => remember(id), [id]);

  // ---- Adding -------------------------------------------------------------------------------------------------
  const centre = () => {
    const box = root.current!.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  };
  const add = (card: NewCard, spot?: { x: number; y: number }) => addCard(id, card, spot ?? centre());

  async function addConversation(spot?: { x: number; y: number }) {
    const c = await attempt(() => call('conversations.create', { projectId: canvas.projectId }));
    if (!c) return;
    await refresh();
    setOpen(add({ kind: 'conversation', refId: c.id }, spot));
  }
  async function addExisting(kind: 'conversation' | 'project', spot?: { x: number; y: number }) {
    const { recent, projects } = useApp.getState();
    const present = new Set(nodes.map((n) => n.data.refId));
    const options =
      kind === 'conversation'
        ? recent.filter((c) => !present.has(c.id)).map((c) => ({ id: c.id, label: c.title, detail: c.projectName ?? 'Not in a project' }))
        : projects.filter((p) => !present.has(p.id)).map((p) => ({ id: p.id, label: p.name, detail: p.rootPath }));
    if (kind === 'project' && options.length === 0) return browseForProject(spot);
    if (options.length === 0) return toast('Every conversation is already on this canvas.');
    const picked = await choose(kind === 'conversation' ? 'Add a conversation' : 'Add a project', options, kind === 'project' ? 'Browse for a folder…' : undefined);
    if (picked === CHOSE_BROWSE) return browseForProject(spot);
    if (picked) add({ kind, refId: picked }, spot);
  }
  /** Any folder: linked as a project first if it is new. */
  async function browseForProject(spot?: { x: number; y: number }) {
    const linked = await attempt(() => call('projects.linkFolder'));
    if (!linked) return;
    const { project, isNew } = linked;
    if (isNew) await refresh();
    const already = useCanvases.getState().open[id]?.nodes.some((n) => n.type === 'project' && n.data.refId === project.id);
    add({ kind: 'project', refId: project.id }, spot);
    toast(already ? `“${project.name}” is already on this canvas` : isNew ? `Linked “${project.name}” and added it` : `Added “${project.name}”`);
  }
  const addItems = (spot?: { x: number; y: number }): MenuEntry[] => [
    { label: 'New conversation', icon: <MessageSquarePlus size={14} />, onSelect: () => void addConversation(spot) },
    { label: 'New note', icon: <StickyNote size={14} />, onSelect: () => setOpen(add({ kind: 'note' }, spot)) },
    { label: 'New group', icon: <Group size={14} />, onSelect: () => void add({ kind: 'group', content: 'Group' }, spot) },
    'separator',
    { label: 'Add a conversation…', icon: <MessageSquare size={14} />, onSelect: () => void addExisting('conversation', spot) },
    { label: 'Add a project…', icon: <FolderGit2 size={14} />, onSelect: () => void addExisting('project', spot) },
    { label: 'Browse for a folder…', icon: <FolderOpen size={14} />, onSelect: () => void browseForProject(spot) },
  ];

  function onDrop(e: DragEvent) {
    const folders = droppedFolders(e.dataTransfer);
    if (folders.length > 0) {
      e.preventDefault();
      const spot = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      void linkFolders(folders).then((projects) => projects.forEach((p, i) => add({ kind: 'project', refId: p.id }, { x: spot.x + i * 40, y: spot.y + i * 40 })));
      return;
    }
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    const { kind, refId } = JSON.parse(raw) as { kind: 'conversation' | 'project'; refId: string };
    add({ kind, refId }, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }

  /** The card with keyboard focus may just have been removed. Without this, the next shortcut would go nowhere. */
  const keepFocus = () => {
    if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const nobody = document.activeElement === document.body || document.activeElement === null;
      if (nobody) root.current?.focus({ preventScroll: true });
    });
  };

  // ---- Doing things with what is selected -----------------------------------------------------------------------
  const removeSelected = () => removeThese([...selected, ...selectedEdges].map((x) => x.id));
  const removeThese = (ids: string[]) => {
    if (ids.length > 0) removeCards(id, ids);
    setOpen(null);
    keepFocus();
  };
  const groupSelected = () => groupThese(selected);
  async function groupThese(cards: CardNode[]) {
    const ids = cards.filter((n) => n.type !== 'frame').map((n) => n.id);
    if (ids.length === 0) return;
    const name = await prompt({ title: 'Group these cards', label: 'Name', initial: 'Group', confirmLabel: 'Group' });
    if (name) groupCards(id, ids, name);
    keepFocus();
  }
  const focusSelected = () => focusThese(selected);
  function focusThese(cards: CardNode[]) {
    // A group stands for the cards in it.
    const ids = new Set(cards.flatMap((n) => (n.type === 'frame' ? nodes.filter((x) => x.parentId === n.id).map((x) => x.id) : [n.id])));
    if (ids.size > 0) navigate({ name: 'focus', canvasId: id, cards: [...ids] });
  }

  /** Right-click on a card: about it, or about all that is selected if it is one of them. */
  function cardMenu(card: CardNode): MenuEntry[] {
    const cards = card.selected ? selected : [card];
    if (!card.selected) follow(id, (c) => ({ nodes: c.nodes.map((n) => (n.selected !== (n.id === card.id) ? { ...n, selected: n.id === card.id } : n)) }));
    const one = cards.length === 1;
    const ref = card.data.refId;
    const to: Route | null = one && ref ? (card.type === 'conversation' ? { name: 'conversation', id: ref } : card.type === 'project' ? { name: 'project', id: ref } : null) : null;
    return [
      ...(to
        ? [
            ...(card.type === 'conversation' ? [{ label: 'Open here', icon: <MessageSquare size={14} />, onSelect: () => setOpen(card.id) }] : []),
            { label: card.type === 'conversation' ? 'Open the conversation' : 'Open the project', icon: <ExternalLink size={14} />, onSelect: () => navigate(to) },
            { label: 'Open to the side', icon: <Columns2 size={14} />, onSelect: () => openSide(to) },
            'separator' as const,
          ]
        : []),
      ...(one && (card.type === 'note' || card.type === 'frame')
        ? [{ label: card.type === 'note' ? 'Edit' : 'Rename…', icon: <Pencil size={14} />, onSelect: () => (card.type === 'note' ? setOpen(card.id) : void renameGroup(card)) }]
        : []),
      { label: 'Focus', icon: <Focus size={14} />, onSelect: () => focusThese(cards) },
      ...(cards.some((n) => n.type !== 'frame') ? [{ label: 'Group…', icon: <Group size={14} />, onSelect: () => void groupThese(cards) }] : []),
      'separator',
      { label: one ? 'Remove from the canvas' : `Remove ${cards.length} cards from the canvas`, icon: <Trash2 size={14} />, danger: true, onSelect: () => removeThese(cards.map((n) => n.id)) },
    ];
  }
  async function renameGroup(card: CardNode) {
    const name = await prompt({ title: 'Rename group', label: 'Name', initial: card.data.content, confirmLabel: 'Rename' });
    if (name) updateCard(id, card.id, { content: name });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (typing(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const actions: [boolean, () => void][] = [
      [key === 'escape', () => setOpen(null)],
      [key === 'delete' || key === 'backspace', removeSelected],
      [mod && key === 'z' && !e.shiftKey, () => undo(id)],
      [mod && (key === 'y' || (key === 'z' && e.shiftKey)), () => redo(id)],
      [mod && key === 'g', () => void groupSelected()],
      [mod && key === 'a', () => follow(id, (c) => ({ nodes: c.nodes.map((n) => ({ ...n, selected: true })) }))],
      [!mod && key === 'f', focusSelected],
      [mod && key === '0', () => void flow.zoomTo(1, { duration: 150 })],
    ];
    const action = actions.find(([matches]) => matches)?.[1];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
    keepFocus();
  }

  // ---- Tasks one agent gave to another, as arrows that draw themselves -------------------------------------------
  const tasks = useTasks();
  const shownEdges = useMemo(() => {
    const cardOf = new Map(nodes.filter((n) => n.type === 'conversation').map((n) => [n.data.refId, n.id]));
    const fromTasks = tasks.flatMap((t): Edge[] => {
      const [source, target] = [cardOf.get(t.fromConversationId), cardOf.get(t.toConversationId)];
      if (!source || !target) return [];
      return [{ id: `task-${t.id}`, source, target, sourceHandle: 'right', targetHandle: 'left', label: `Task: ${t.state}`, animated: t.state === 'working', selectable: false, focusable: false, style: { strokeDasharray: '6 5' } }];
    });
    return [...edges, ...fromTasks];
  }, [edges, tasks, nodes]);

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="relative h-full w-full outline-none"
      onKeyDown={onKeyDown}
      onDragOver={(e) => (e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes('Files')) && e.preventDefault()}
      onDrop={onDrop}
    >
      <CanvasContext value={context}>
        <ReactFlow
          nodes={nodes}
          edges={shownEdges}
          nodeTypes={cardTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDragStart={start}
          onSelectionDragStart={start}
          onNodeDragStop={onDragStop}
          onSelectionDragStop={(e, dragged) => onDragStop(e, null, dragged as CardNode[])}
          onNodeClick={(e, node) => {
            if (openId && openId !== node.id) setOpen(null);
            if (!e.shiftKey && !e.ctrlKey && (e.target as HTMLElement).closest('[data-open]')) setOpen(node.id);
          }}
          onPaneClick={() => {
            setOpen(null);
            root.current?.focus();
          }}
          onPaneContextMenu={(e) => showContextMenu(e, addItems(flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })))}
          onNodeContextMenu={(e, node) => showContextMenu(e, cardMenu(node))}
          onDoubleClick={(e: ReactMouseEvent) => {
            if ((e.target as HTMLElement).classList.contains('react-flow__pane')) void addConversation(flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
          }}
          onEdgeDoubleClick={(_e, edge) => {
            if (edge.id.startsWith('task-')) return;
            void prompt({ title: 'Name this arrow', label: 'Text', initial: typeof edge.label === 'string' ? edge.label : '', confirmLabel: 'Save' }).then(
              (label) => label && change(id, (c) => ({ edges: c.edges.map((x) => (x.id === edge.id ? { ...x, label } : x)) })),
            );
          }}
          onMoveEnd={(_e, v) => void call('canvases.saveViewport', { id, x: v.x, y: v.y, zoom: v.zoom }).catch(() => undefined)}
          defaultViewport={{ x: canvas.viewX, y: canvas.viewY, zoom: canvas.viewZoom }}
          defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--text-faint)' } }}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={36}
          minZoom={0.08}
          maxZoom={2}
          panOnScroll
          panOnDrag={[1]}
          selectionOnDrag
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={['Shift', 'Control']}
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          onlyRenderVisibleElements
        >
          <Background gap={24} size={1.4} color="var(--line-strong)" />
          <Overview />
        </ReactFlow>
      </CanvasContext>

      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="max-w-[46ch] text-center">
            <h2 className="text-title font-semibold">An empty canvas</h2>
            <p className="mt-1.5 text-muted">Double-click to start a conversation here, right-click for more, or drag conversations and projects in from the sidebar.</p>
          </div>
        </div>
      )}

      {/* They wrap below each other where there is little room, as in a split view. */}
      <div className="pointer-events-none absolute top-3 right-9 left-3 z-10 flex flex-wrap gap-2">
      <Toolbar>
        <Menu
          align="start"
          items={addItems()}
          trigger={(toggle) => (
            <button type="button" onClick={toggle} className="flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-2.5 font-medium text-on-accent hover:bg-accent-strong">
              <Plus size={15} /> Add
            </button>
          )}
        />
        <IconButton label="Undo (Ctrl Z)" disabled={doc.past.length === 0} onClick={() => undo(id)}>
          <Undo2 size={15} />
        </IconButton>
        <IconButton label="Redo (Ctrl Y)" disabled={doc.future.length === 0} onClick={() => redo(id)}>
          <Redo2 size={15} />
        </IconButton>
        <IconButton label="Show everything" disabled={nodes.length === 0} onClick={() => void flow.fitView({ padding: 0.15, duration: 200, maxZoom: 1 })}>
          <Maximize size={15} />
        </IconButton>
        <ZoomLevel />
      </Toolbar>

      {(selected.length > 0 || selectedEdges.length > 0) && openId === null && (
        <Toolbar>
          {selected.length > 0 && (
            <>
              <ToolButton icon={<Focus size={14} />} label="Focus" title="Fill the window with these cards (F)" onClick={focusSelected} />
              {selected.some((n) => n.type !== 'frame') && <ToolButton icon={<Group size={14} />} label="Group" title="Put a group around these cards (Ctrl G)" onClick={() => void groupSelected()} />}
              {selected.length === 1 && (selected[0]!.type === 'note' || selected[0]!.type === 'frame') && (
                <div role="group" aria-label="Color" className="flex items-center gap-1 px-1.5">
                  {[null, ...(Object.keys(tints) as CanvasColor[])].map((color) => (
                    <button
                      key={color ?? 'none'}
                      type="button"
                      aria-label={color ?? 'No color'}
                      aria-pressed={selected[0]!.data.color === color}
                      onClick={() => updateCard(id, selected[0]!.id, { color })}
                      className="size-4 rounded-full border border-line-strong aria-pressed:ring-2 aria-pressed:ring-accent"
                      style={{ background: color ? tints[color] : 'var(--raised)' }}
                    />
                  ))}
                </div>
              )}
            </>
          )}
          <ToolButton icon={<Trash2 size={14} />} label="Remove" title="Remove from this canvas (Delete). Conversations and projects are kept." onClick={removeSelected} />
        </Toolbar>
      )}
      </div>

    </div>
  );
}

function Toolbar({ children }: { children: ReactNode }) {
  return <div className="pointer-events-auto flex items-center gap-0.5 rounded-[var(--radius-panel)] border border-line bg-raised p-1 shadow-float">{children}</div>;
}

/** The map of the whole canvas, where there is room for it. */
function Overview() {
  const roomy = useViewportStore((s) => s.width > 620);
  if (!roomy) return null;
  return (
    <MiniMap
      pannable
      zoomable
      className="overflow-hidden rounded-[var(--radius-control)] border border-line"
      bgColor="var(--raised)"
      maskColor="color-mix(in srgb, var(--bg) 60%, transparent)"
      nodeColor={(n) => (n.type === 'frame' ? 'color-mix(in srgb, var(--text) 10%, transparent)' : 'var(--line-strong)')}
    />
  );
}

function ToolButton({ icon, label, title, onClick }: { icon: ReactNode; label: string; title: string; onClick: () => void }) {
  return (
    <button type="button" title={title} onClick={onClick} className="flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-small text-muted hover:bg-hover hover:text-text">
      {icon}
      {label}
    </button>
  );
}

function ZoomLevel() {
  const zoom = useViewportStore((s) => Math.round(s.transform[2] * 100));
  const flow = useReactFlow();
  return (
    <button type="button" title="Back to 100% (Ctrl 0)" onClick={() => void flow.zoomTo(1, { duration: 150 })} className="h-8 w-12 rounded-[var(--radius-control)] text-small text-muted tabular-nums hover:bg-hover hover:text-text">
      {zoom}%
    </button>
  );
}

function useTasks(): AgentTask[] {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  useEffect(() => {
    const load = () => void call('tasks.list').then(setTasks, () => undefined);
    load();
    return on('tasks.changed', load);
  }, []);
  return tasks;
}
