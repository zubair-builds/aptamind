'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import {
  DEFAULT_TITLE,
  buildSpec,
  countByLevel,
  issuesForNode,
  issuesWithoutNode,
  specSignature,
  visibleBanner,
  type Banner,
  type CanvasNodeData,
} from '@/lib/canvas/model';
import { initialConfig } from '@/lib/canvas/palette';
import { TEMPLATES, instantiateTemplate, type CanvasTemplate } from '@/lib/canvas/templates';
import type { CanvasCapability, CanvasIssue } from '@/lib/canvas/types';
import s from './canvas.module.css';
import { Inspector, InspectorEmpty } from './Inspector';
import { Palette } from './Palette';

type CanvasNode = Node<CanvasNodeData & { errors?: number; warnings?: number }>;

function StepNode({ data, selected }: NodeProps<CanvasNode>) {
  return (
    <div className={`${s.node} ${s[`stage-${data.stage}`] ?? ''} ${selected ? s.nodeSelected : ''}`}>
      <Handle type="target" position={Position.Left} />
      <div className={s.nodeLabel}>{data.label}</div>
      <div className={s.nodeType}>
        {data.capabilityType}@{data.capabilityVersion}
      </div>
      {(data.errors ?? 0) + (data.warnings ?? 0) > 0 && (
        <div className={s.nodeBadges}>
          {data.errors ? (
            <span className={`${s.badge} ${s.badgeError}`}>
              {data.errors} {data.errors === 1 ? 'error' : 'errors'}
            </span>
          ) : null}
          {data.warnings ? (
            <span className={`${s.badge} ${s.badgeWarn}`}>
              {data.warnings} {data.warnings === 1 ? 'note' : 'notes'}
            </span>
          ) : null}
        </div>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes: NodeTypes = { step: StepNode };

const isStructuredIssue = (v: unknown): v is CanvasIssue =>
  typeof v === 'object' && v !== null && typeof (v as CanvasIssue).message === 'string' && 'level' in v;

export default function WorkflowCanvas() {
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [capabilities, setCapabilities] = useState<CanvasCapability[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [validated, setValidated] = useState<{
    signature: string;
    issues: CanvasIssue[];
    failed?: boolean;
  } | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [registering, setRegistering] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<CanvasTemplate | null>(null);

  useEffect(() => {
    let live = true;
    fetch('/api/canvas/capabilities')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Couldn't load steps (${r.status})`))))
      .then((data: { enabled: boolean; items: CanvasCapability[] }) => {
        if (!live) return;
        setEnabled(data.enabled);
        setCapabilities(data.items ?? []);
      })
      .catch((e: unknown) => live && setLoadError(e instanceof Error ? e.message : "Couldn't load steps"));
    return () => {
      live = false;
    };
  }, []);

  const spec = useMemo(() => buildSpec(title, nodes, edges), [title, nodes, edges]);
  const signature = useMemo(() => specSignature(spec), [spec]);

  // Dry-run the graph on the server (debounced). The server is the authority on validity.
  useEffect(() => {
    if (!enabled || nodes.length === 0) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      fetch('/api/workflows/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: signature,
        signal: ctl.signal,
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data: { issues?: CanvasIssue[] }) => setValidated({ signature, issues: data.issues ?? [] }))
        .catch((e: unknown) => {
          // An aborted request means a newer graph is being checked; anything else is a failed check.
          if (!(e instanceof DOMException && e.name === 'AbortError'))
            setValidated({ signature, issues: [], failed: true });
        });
    }, 400);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
    // `signature` is the serialized spec; it is the only input.
  }, [signature, enabled, nodes.length === 0]);

  const latestSignature = useRef(signature);
  latestSignature.current = signature;

  const issues = useMemo(
    () => (nodes.length === 0 ? [] : (validated?.issues ?? [])),
    [validated, nodes.length],
  );
  const checkFailed = validated?.failed === true && validated.signature === signature;
  const checking = nodes.length > 0 && enabled && validated?.signature !== signature;
  const nodeIds = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const generalIssues = issuesWithoutNode(issues, nodeIds);
  const totals = countByLevel(issues);
  const shownBanner = visibleBanner(banner, signature);

  const displayNodes = useMemo(
    () =>
      nodes.map((n) => {
        const c = countByLevel(issuesForNode(issues, n.id));
        return { ...n, data: { ...n.data, errors: c.errors, warnings: c.warnings } };
      }),
    [nodes, issues],
  );

  const selected = nodes.find((n) => n.selected);
  const capabilityOf = (type: string, version: number) =>
    capabilities.find((c) => c.type === type && c.version === version);

  const onConnect = useCallback((params: Connection) => setEdges((eds) => addEdge(params, eds)), [setEdges]);

  const addStep = (cap: CanvasCapability) => {
    setNodes((nds) => {
      const base = cap.type.split('.').pop() ?? 'step';
      let n = nds.length + 1;
      while (nds.some((x) => x.id === `${base}_${n}`)) n += 1;
      const index = nds.length;
      const node: CanvasNode = {
        id: `${base}_${n}`,
        type: 'step',
        position: { x: 40 + (index % 3) * 260, y: 60 + Math.floor(index / 3) * 130 },
        selected: true,
        data: {
          label: cap.title,
          stage: cap.stage,
          capabilityType: cap.type,
          capabilityVersion: cap.version,
          config: initialConfig(cap.type),
          input: {},
        },
      };
      return [...nds.map((x) => ({ ...x, selected: false })), node];
    });
  };

  const updateNode = (id: string, patch: Partial<CanvasNodeData>) =>
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));

  const flowRef = useRef<{ fitView: (options?: { padding?: number }) => unknown } | null>(null);

  const applyTemplate = (t: CanvasTemplate) => {
    const inst = instantiateTemplate(t, capabilities);
    setNodes(inst.nodes.map((n) => ({ ...n, type: 'step' })));
    setEdges(inst.edges);
    // Keep a title the user chose; only replace the default or another template's title.
    if (title === DEFAULT_TITLE || TEMPLATES.some((x) => x.title === title)) setTitle(inst.title);
    setPendingTemplate(null);
    // Show the whole template once the nodes are laid out.
    setTimeout(() => void flowRef.current?.fitView({ padding: 0.2 }), 50);
  };

  const chooseTemplate = (t: CanvasTemplate) => {
    if (nodes.length === 0) applyTemplate(t);
    else setPendingTemplate(t);
  };

  const exportSpec = () => {
    const blob = new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.key}.workflow.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const registerSpec = async () => {
    if (nodes.length === 0) {
      setBanner({ signature, tone: 'error', message: 'Add at least one step before registering.' });
      return;
    }
    setRegistering(true);
    setBanner(null);
    try {
      const res = await fetch('/api/workflows', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: signature,
      });
      const data = (await res.json().catch(() => ({}))) as {
        key?: string;
        version?: number;
        created?: boolean;
        error?: { message?: string; issues?: unknown[] };
        message?: string;
      };
      if (!res.ok) {
        const structured = (data.error?.issues ?? []).filter(isStructuredIssue);
        // Only while the graph is still the one that was sent: a stale answer must not overwrite a newer check.
        if (structured.length > 0 && latestSignature.current === signature)
          setValidated({ signature, issues: structured });
        setBanner({
          signature,
          tone: 'error',
          message: data.error?.message ?? data.message ?? `Registration failed (${res.status})`,
        });
      } else {
        setBanner({
          signature,
          tone: 'success',
          message: data.created
            ? `Registered as ${data.key} (version ${data.version}).`
            : `Already registered as ${data.key} (version ${data.version}).`,
        });
      }
    } catch (e) {
      setBanner({ signature, tone: 'error', message: e instanceof Error ? e.message : 'Network error' });
    } finally {
      setRegistering(false);
    }
  };

  if (loadError) {
    return (
      <p className={`${s.banner} ${s.bannerError}`} role="alert">
        {loadError}
      </p>
    );
  }
  if (!enabled) {
    return (
      <p className={`${s.banner} ${s.bannerInfo}`} role="status">
        Canvas authoring is turned off on this deployment (CANVAS_AUTHORING_ENABLED).
      </p>
    );
  }

  return (
    <div className={s.page}>
      <div className={s.toolbar}>
        <input
          className={s.titleInput}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="Workflow name"
          placeholder="Workflow name"
        />
        <div className={s.toolbarGroup} role="group" aria-label="Templates">
          <span className={s.toolbarLabel}>Start from</span>
          {TEMPLATES.map((t) => (
            <Button
              key={t.id}
              size="sm"
              onClick={() => chooseTemplate(t)}
              disabled={capabilities.length === 0}
            >
              {t.name}
            </Button>
          ))}
        </div>
        <span className={s.spacer} />
        {nodes.length > 0 && (
          <span className={s.summary} aria-live="polite">
            {checkFailed
              ? "Couldn't check this workflow"
              : checking
                ? 'Checking…'
                : totals.errors > 0
                  ? `${totals.errors} ${totals.errors === 1 ? 'error' : 'errors'} to fix`
                  : totals.warnings > 0
                    ? `Ready · ${totals.warnings} ${totals.warnings === 1 ? 'note' : 'notes'}`
                    : 'Ready to register'}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setShowPreview((v) => !v)}
          aria-pressed={showPreview}
        >
          {showPreview ? 'Hide spec' : 'Show spec'}
        </Button>
        <Button size="sm" onClick={exportSpec} disabled={nodes.length === 0}>
          Export spec
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={registerSpec}
          pending={registering}
          pendingLabel="Registering…"
        >
          Register workflow
        </Button>
      </div>

      {shownBanner && (
        <div
          className={`${s.banner} ${shownBanner.tone === 'success' ? s.bannerSuccess : s.bannerError}`}
          role={shownBanner.tone === 'success' ? 'status' : 'alert'}
        >
          {shownBanner.message}
        </div>
      )}
      {generalIssues.some((i) => i.level === 'error') && (
        <div className={`${s.banner} ${s.bannerError}`} role="status">
          Problems that are not tied to one step:
          <ul className={s.bannerList}>
            {generalIssues
              .filter((i) => i.level === 'error')
              .map((i, n) => (
                <li key={`${i.path}-${n}`}>{i.message}</li>
              ))}
          </ul>
        </div>
      )}

      <div className={s.workspace}>
        <Palette capabilities={capabilities} onAdd={addStep} />
        <div className={s.flow}>
          <ReactFlow
            nodes={displayNodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            nodeTypes={nodeTypes}
            fitView
            onInit={(instance) => {
              flowRef.current = instance;
            }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} />
            <MiniMap pannable zoomable />
            <Controls />
          </ReactFlow>
          {nodes.length === 0 && (
            <div className={s.empty}>
              <p>Add a step from the list, or start from a template.</p>
            </div>
          )}
        </div>
        {selected ? (
          <Inspector
            key={selected.id}
            nodeId={selected.id}
            data={selected.data}
            capability={capabilityOf(selected.data.capabilityType, selected.data.capabilityVersion)}
            capabilities={capabilities}
            issues={issuesForNode(issues, selected.id)}
            onChange={(patch) => updateNode(selected.id, patch)}
          />
        ) : (
          <InspectorEmpty />
        )}
      </div>

      {showPreview && <pre className={s.previewPane}>{JSON.stringify(spec, null, 2)}</pre>}

      <Dialog
        open={pendingTemplate !== null}
        onClose={() => setPendingTemplate(null)}
        title="Replace the current canvas?"
        description="Starting from a template replaces the steps and connections on the canvas."
        footer={
          <div className={s.dialogActions}>
            <Button onClick={() => setPendingTemplate(null)}>Keep my canvas</Button>
            <Button variant="primary" onClick={() => pendingTemplate && applyTemplate(pendingTemplate)}>
              Replace with template
            </Button>
          </div>
        }
      />
    </div>
  );
}
