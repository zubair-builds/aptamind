'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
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
import { autoWireNode, reconcileBindings, runInputSources, stepSources } from '@/lib/canvas/bindings';
import { branchesOf, nextBranch } from '@/lib/canvas/branches';
import {
  DEFAULT_TITLE,
  buildSpec,
  countByLevel,
  entryNodeIds,
  hasUserContent,
  issuesForNode,
  issuesWithoutNode,
  specSignature,
  visibleBanner,
  type Banner,
  type CanvasNodeData,
} from '@/lib/canvas/model';
import { buildRunInput } from '@/lib/canvas/run';
import { START_ID } from '@/lib/canvas/start';
import { initialConfig } from '@/lib/canvas/palette';
import { TEMPLATES, instantiateTemplate, startNodeData, type CanvasTemplate } from '@/lib/canvas/templates';
import type { CanvasCapability, CanvasIssue } from '@/lib/canvas/types';
import s from './canvas.module.css';
import { EdgeInspector, Inspector, InspectorEmpty } from './Inspector';
import { Palette } from './Palette';
import { RunPanel } from './RunPanel';
import { useRunPolling } from './useRunPolling';
import { InvalidFieldsProvider } from './validity';

type CanvasNode = Node<CanvasNodeData & { errors?: number; warnings?: number }>;

const RUN_STATE_LABEL: Record<string, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  FANNING_OUT: 'Running',
  RETRY_SCHEDULED: 'Retrying',
  WAITING: 'Waiting',
  COMPLETED: 'Done',
  FAILED: 'Failed',
  SKIPPED: 'Skipped',
  CANCELLED: 'Cancelled',
};
const RUN_STATE_CLASS: Record<string, string | undefined> = {
  COMPLETED: s.runOk,
  FAILED: s.badgeError,
  RETRY_SCHEDULED: s.badgeWarn,
  WAITING: s.badgeWarn,
};

/** The state of the step in the run shown below, on the node itself (the text carries the meaning). */
function RunStateBadge({ state }: { state?: string }) {
  if (!state) return null;
  return (
    <div className={s.nodeBadges}>
      <span className={`${s.badge} ${RUN_STATE_CLASS[state] ?? s.runLive}`}>
        {RUN_STATE_LABEL[state] ?? state}
      </span>
    </div>
  );
}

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
      <RunStateBadge state={data.runState} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** The Start node: where every run begins. It has an output only and cannot be deleted. */
function StartNode({ data, selected }: NodeProps<CanvasNode>) {
  const names = (data.runInput ?? []).filter((r) => r.name !== '').map((r) => r.name);
  return (
    <div className={`${s.node} ${s.nodeStart} ${selected ? s.nodeSelected : ''}`}>
      <div className={s.nodeLabel}>{data.label}</div>
      <div className={s.nodeType}>
        {names.length > 0 ? `Run input: ${names.join(', ')}` : 'Run input: none'}
      </div>
      {(data.errors ?? 0) > 0 && (
        <div className={s.nodeBadges}>
          <span className={`${s.badge} ${s.badgeError}`}>
            {data.errors} {data.errors === 1 ? 'error' : 'errors'}
          </span>
        </div>
      )}
      <RunStateBadge state={data.runState} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes: NodeTypes = { step: StepNode, start: StartNode };

const INVALID_FIELDS_MESSAGE = (action: string) =>
  `Fix the fields marked as not valid before ${action}. What you typed there has not been applied to the workflow.`;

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
  // The graph last saved from here, and the run started from it (shown until the graph changes).
  const [saved, setSaved] = useState<{ signature: string; key: string; version: number } | null>(null);
  const [runStart, setRunStart] = useState<{
    runId: string;
    workflowKey: string;
    state: string;
    signature: string;
  } | null>(null);
  const [runValues, setRunValues] = useState<Record<string, string>>({});
  const [runErrors, setRunErrors] = useState<Record<string, string>>({});
  const runView = useRunPolling(runStart);
  const [showPreview, setShowPreview] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<CanvasTemplate | null>(null);
  const [invalidFields, setInvalidFields] = useState(0);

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
  // The Start node is added with the first step; "empty" means no steps.
  const stepCount = nodes.filter((n) => n.id !== START_ID).length;
  const signature = useMemo(() => specSignature(spec), [spec]);

  // Dry-run the graph on the server (debounced). The server is the authority on validity.
  useEffect(() => {
    if (!enabled || stepCount === 0) return;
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
  }, [signature, enabled, stepCount === 0]);

  const latestSignature = useRef(signature);
  latestSignature.current = signature;

  // Issues describe one version of the graph: after any edit they are hidden until the new check
  // arrives, so a node never shows a problem (or a clean bill) from an older graph.
  const issues = useMemo(
    () => (stepCount === 0 || validated?.signature !== signature ? [] : validated.issues),
    [validated, stepCount, signature],
  );
  const checkFailed = validated?.failed === true && validated.signature === signature;
  const checking = stepCount > 0 && enabled && validated?.signature !== signature;
  const nodeIds = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const generalIssues = issuesWithoutNode(issues, nodeIds);
  const totals = countByLevel(issues);
  const shownBanner = visibleBanner(banner, signature);

  // The run's step states sit on the nodes only while the graph is the one that was run.
  const overlay = runStart !== null && runStart.signature === signature;
  const startRows = nodes.find((n) => n.id === START_ID)?.data.runInput ?? [];
  const stepNames = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n.data.label])), [nodes]);
  const errorCount = countByLevel(issues).errors;
  // Why Save is off (shown next to the buttons): a graph the server has already refused, or text that
  // could not be applied, cannot be saved.
  const blockReason =
    stepCount === 0
      ? 'Add a step to save this workflow.'
      : invalidFields > 0
        ? INVALID_FIELDS_MESSAGE('saving')
        : errorCount > 0
          ? `Fix the ${errorCount === 1 ? 'error' : `${errorCount} errors`} marked on the steps to save.`
          : null;

  const displayNodes = useMemo(
    () =>
      nodes.map((n) => {
        const c = countByLevel(issuesForNode(issues, n.id));
        return {
          ...n,
          data: {
            ...n.data,
            errors: c.errors,
            warnings: c.warnings,
            runState: overlay ? runView?.nodes[n.id] : undefined,
          },
        };
      }),
    [nodes, issues, overlay, runView],
  );

  const selected = nodes.find((n) => n.selected);
  const selectedEdge = selected ? undefined : edges.find((e) => e.selected);
  const startNode = nodes.find((n) => n.id === START_ID);
  // The Start node's connections are derived from the graph (it leads into every entry step).
  const displayEdges = useMemo(
    () => [
      ...entryNodeIds(nodes, edges).flatMap((target) =>
        startNode
          ? [
              {
                id: `${START_ID}->${target}`,
                source: START_ID,
                target,
                selectable: false,
                deletable: false,
                focusable: false,
              } satisfies Edge,
            ]
          : [],
      ),
      ...edges,
    ],
    [nodes, edges, startNode],
  );
  const capabilityOf = (type: string, version: number) =>
    capabilities.find((c) => c.type === type && c.version === version);

  // A connection orders two steps. It also wires the target's empty inputs from what is upstream, and
  // from If/Switch it follows the first branch nothing uses yet.
  const onConnect = (params: Connection) => {
    if (!params.source || !params.target || params.source === params.target) return;
    if (params.source === START_ID || params.target === START_ID) return; // Start is connected for you
    const from = nodes.find((n) => n.id === params.source);
    const branch = from
      ? nextBranch(
          from.data.capabilityType,
          from.data.config,
          edges.filter((e) => e.source === from.id),
        )
      : undefined;
    const nextEdges = addEdge({ ...params, ...(branch ? { data: { branch }, label: branch } : {}) }, edges);
    setEdges(nextEdges);
    setNodes((nds) => autoWireNode(params.target, nds, nextEdges, capabilities));
  };

  // After connections or steps are removed: drop bindings that point at a step that no longer leads
  // into the step (they could only fail), and wire the freed inputs again.
  const topology = useMemo(
    () => JSON.stringify([nodes.map((n) => n.id), edges.map((e) => [e.source, e.target])]),
    [nodes, edges],
  );
  useEffect(() => {
    setNodes((nds) => reconcileBindings(nds, edges, capabilities));
    // `topology` stands for the ids and connections; the rest is read fresh.
  }, [topology, capabilities]);

  const addStep = (cap: CanvasCapability) => {
    setNodes((nds) => {
      const base = cap.type.split('.').pop() ?? 'step';
      const steps = nds.filter((x) => x.id !== START_ID).length;
      let n = steps + 1;
      while (nds.some((x) => x.id === `${base}_${n}`)) n += 1;
      const node: CanvasNode = {
        id: `${base}_${n}`,
        type: 'step',
        position: { x: 300 + (steps % 3) * 260, y: 60 + Math.floor(steps / 3) * 130 },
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
      // Every canvas workflow begins at the Start node; it arrives with the first step.
      const start: CanvasNode[] = nds.some((x) => x.id === START_ID)
        ? []
        : [
            {
              id: START_ID,
              type: 'start',
              deletable: false,
              position: { x: 40, y: 60 },
              data: startNodeData(capabilities),
            },
          ];
      return [...start, ...nds.map((x) => ({ ...x, selected: false })), node];
    });
  };

  const updateNode = (id: string, patch: Partial<CanvasNodeData>) =>
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));

  const flowRef = useRef<{ fitView: (options?: { padding?: number }) => unknown } | null>(null);

  const applyTemplate = (t: CanvasTemplate) => {
    const inst = instantiateTemplate(t, capabilities);
    setNodes(
      inst.nodes.map((n) =>
        n.id === START_ID ? { ...n, type: 'start', deletable: false } : { ...n, type: 'step' },
      ),
    );
    setEdges(inst.edges);
    // Keep a title the user chose; only replace the default or another template's title.
    if (title === DEFAULT_TITLE || TEMPLATES.some((x) => x.title === title)) setTitle(inst.title);
    setPendingTemplate(null);
    // Show the whole template once the nodes are laid out.
    setTimeout(() => void flowRef.current?.fitView({ padding: 0.2 }), 50);
  };

  const chooseTemplate = (t: CanvasTemplate) => {
    if (!hasUserContent(nodes)) applyTemplate(t);
    else setPendingTemplate(t);
  };

  const exportSpec = () => {
    if (invalidFields > 0) {
      setBanner({ signature, tone: 'error', message: INVALID_FIELDS_MESSAGE('exporting') });
      return;
    }
    const blob = new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.key}.workflow.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /**
   * Save: register the graph (a structured 400 is mapped onto the steps). Save & Run: save, then start a run
   * with the run input from the form and follow it. A graph that was already saved from here is not
   * registered again (the key is taken), it is just run.
   */
  const saveWorkflow = async (andRun: boolean) => {
    if (stepCount === 0) {
      setBanner({ signature, tone: 'error', message: 'Add at least one step before saving.' });
      return;
    }
    if (invalidFields > 0) {
      setBanner({ signature, tone: 'error', message: INVALID_FIELDS_MESSAGE('saving') });
      return;
    }
    let input: Record<string, unknown> = {};
    if (andRun) {
      const built = buildRunInput(startRows, runValues);
      setRunErrors(built.ok ? {} : built.errors);
      if (!built.ok) {
        setBanner({
          signature,
          tone: 'error',
          message: 'Fill in the run input marked below, then run again.',
        });
        return;
      }
      input = built.input;
    }
    setRegistering(true);
    setBanner(null);
    try {
      let target = saved?.signature === signature ? saved : null;
      if (!target) {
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
        if (!res.ok || !data.key) {
          const structured = (data.error?.issues ?? []).filter(isStructuredIssue);
          // Only while the graph is still the one that was sent: a stale answer must not overwrite a newer check.
          if (structured.length > 0 && latestSignature.current === signature)
            setValidated({ signature, issues: structured });
          setBanner({
            signature,
            tone: 'error',
            message: data.error?.message ?? data.message ?? `Saving failed (${res.status})`,
          });
          return;
        }
        target = { signature, key: data.key, version: data.version ?? 1 };
        setSaved(target);
        if (!andRun)
          setBanner({
            signature,
            tone: 'success',
            message: data.created
              ? `Saved as ${data.key} (version ${data.version}).`
              : `Already saved as ${data.key} (version ${data.version}).`,
          });
      } else if (!andRun) {
        setBanner({
          signature,
          tone: 'success',
          message: `Already saved as ${target.key} (version ${target.version}).`,
        });
      }
      if (!andRun) return;

      const res = await fetch(`/api/workflows/${encodeURIComponent(target.key)}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input, version: target.version }),
      });
      const started = (await res.json().catch(() => ({}))) as {
        runId?: string;
        state?: string;
        error?: { message?: string };
        message?: string;
      };
      if (!res.ok || !started.runId) {
        setBanner({
          signature,
          tone: 'error',
          message: `Saved as ${target.key}, but the run did not start: ${
            started.error?.message ?? started.message ?? `error ${res.status}`
          }`,
        });
        return;
      }
      setRunStart({
        runId: started.runId,
        workflowKey: target.key,
        state: started.state ?? 'PENDING',
        signature,
      });
      setBanner({
        signature,
        tone: 'success',
        message: `Saved as ${target.key} (version ${target.version}). Run started.`,
      });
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
    <InvalidFieldsProvider onChange={setInvalidFields}>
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
          {stepCount > 0 && (
            <span className={s.summary} aria-live="polite">
              {checkFailed
                ? "Couldn't check this workflow"
                : checking
                  ? 'Checking…'
                  : totals.errors > 0
                    ? `${totals.errors} ${totals.errors === 1 ? 'error' : 'errors'} to fix`
                    : totals.warnings > 0
                      ? `Ready · ${totals.warnings} ${totals.warnings === 1 ? 'note' : 'notes'}`
                      : 'Ready to save'}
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
          <Button size="sm" onClick={exportSpec} disabled={stepCount === 0}>
            Export spec
          </Button>
          <Button
            size="sm"
            onClick={() => void saveWorkflow(false)}
            disabled={registering || blockReason !== null}
            aria-describedby={blockReason && stepCount > 0 ? 'save-block-reason' : undefined}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => void saveWorkflow(true)}
            pending={registering}
            pendingLabel={saved?.signature === signature ? 'Starting run…' : 'Saving…'}
            disabled={blockReason !== null}
            aria-describedby={blockReason && stepCount > 0 ? 'save-block-reason' : undefined}
          >
            {saved?.signature === signature ? 'Run' : 'Save & Run'}
          </Button>
        </div>
        {blockReason && stepCount > 0 && (
          <p id="save-block-reason" className={s.blockReason}>
            {blockReason}
          </p>
        )}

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
              edges={displayEdges}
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
            {stepCount === 0 && (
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
              sources={stepSources(selected.id, nodes, edges, capabilities)}
              runInputSources={runInputSources(startNode?.data.runInput)}
              onChange={(patch) => updateNode(selected.id, patch)}
            />
          ) : selectedEdge ? (
            <EdgeInspector
              key={selectedEdge.id}
              from={selectedEdge.source}
              to={selectedEdge.target}
              branches={(() => {
                const from = nodes.find((n) => n.id === selectedEdge.source);
                return from ? branchesOf(from.data.capabilityType, from.data.config) : undefined;
              })()}
              branch={selectedEdge.data?.branch as string | undefined}
              onBranch={(branch) =>
                setEdges((eds) =>
                  eds.map((e) =>
                    e.id === selectedEdge.id ? { ...e, data: branch ? { branch } : {}, label: branch } : e,
                  ),
                )
              }
            />
          ) : (
            <InspectorEmpty />
          )}
        </div>

        {showPreview && <pre className={s.previewPane}>{JSON.stringify(spec, null, 2)}</pre>}

        {stepCount > 0 && (
          <RunPanel
            view={runView}
            rows={startRows}
            values={runValues}
            onValues={(next) => {
              setRunValues(next);
              setRunErrors({});
            }}
            errors={runErrors}
            labels={stepNames}
          />
        )}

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
    </InvalidFieldsProvider>
  );
}
