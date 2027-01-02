import {
  buildStatechartMermaid,
  type DeclarativeStateNode,
  type DeclarativeStatechart,
  type StatechartMermaidEdge,
} from "@t3tools/shared/sakuban";
import { T, useGT, Var } from "gt-react";
import { EyeIcon, Maximize2Icon, PlayIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createMachine, getStateNodes, initialTransition, transition } from "xstate";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { MermaidDiagram, type MermaidSvgApi } from "../chat/MermaidDiagram";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SakubanInlineAlert } from "./SakubanAuxPanel";
import "./sakubanCanvas.css";

export interface SakubanStatechartSimulatorProps {
  readonly config: DeclarativeStatechart;
  readonly guards: readonly string[];
  readonly actions: readonly string[];
}

interface TraceEntry {
  readonly id: number;
  readonly from: string;
  readonly event: string;
  readonly to: string;
  readonly actions: readonly { readonly key: string; readonly name: string }[];
}

function collectActiveStatePaths(
  value: unknown,
  prefix = "",
  out = new Set<string>(),
): Set<string> {
  if (typeof value === "string") {
    const path = prefix ? `${prefix}.${value}` : value;
    out.add(path);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      out.add(nextPrefix);
      collectActiveStatePaths(nested, nextPrefix, out);
    }
  }
  return out;
}

function formatStateValue(value: unknown): string {
  if (typeof value === "string") return value;
  const paths = [...collectActiveStatePaths(value)];
  return paths.length > 0 ? paths.join(", ") : "(root)";
}

function collectAvailableEvents(
  config: DeclarativeStatechart,
  activeStatePaths: ReadonlySet<string>,
): string[] {
  const events = new Set<string>();
  const addNodeEvents = (node: DeclarativeStateNode) => {
    for (const eventName of Object.keys(node.on ?? {})) {
      events.add(eventName);
    }
  };
  addNodeEvents(config);

  const visit = (path: string, node: DeclarativeStateNode) => {
    if (path && activeStatePaths.has(path)) {
      addNodeEvents(node);
    }
    for (const [name, child] of Object.entries(node.states ?? {})) {
      visit(path ? `${path}.${name}` : name, child);
    }
  };
  visit("", config);

  return [...events].sort();
}

export function buildSimulationMachine(
  config: DeclarativeStatechart,
  guards: readonly string[],
  actions: readonly string[],
  guardValues: Readonly<Record<string, boolean>>,
) {
  const guardImpls: Record<string, () => boolean> = {};
  for (const name of guards) {
    guardImpls[name] = () => guardValues[name] ?? true;
  }
  const actionImpls: Record<string, () => void> = {};
  for (const name of actions) {
    actionImpls[name] = () => {};
  }
  return createMachine(
    { ...(config as Parameters<typeof createMachine>[0]), options: { maxIterations: 1000 } },
    {
      guards: guardImpls,
      actions: actionImpls,
    },
  );
}

type MachineInstance = ReturnType<typeof buildSimulationMachine>;
type MachineSnapshot = ReturnType<typeof initialTransition<MachineInstance>>[0];
type SimulationTransition = ReturnType<MachineInstance["getTransitionData"]>[number];
type SimulationStateNode = SimulationTransition["source"];

function checkSnapshot(snapshot: MachineSnapshot) {
  if (snapshot.status === "error") throw snapshot.error;
}

function resolveMachineSnapshot(
  machine: MachineInstance,
  currentSnapshot: MachineSnapshot,
): MachineSnapshot {
  const historyValue = Object.fromEntries(
    Object.entries(currentSnapshot.historyValue).map(([id, nodes]) => [
      id,
      nodes.map((node) => machine.getStateNodeById(node.id)),
    ]),
  );
  // XState consults the snapshot's machine for guard implementations; remap history nodes to it.
  return machine.resolveState({
    value: currentSnapshot.value,
    context: currentSnapshot.context,
    historyValue,
  });
}

export function stepSimulationSnapshot(
  machine: MachineInstance,
  currentSnapshot: MachineSnapshot,
  eventName: string,
) {
  const snapshot = resolveMachineSnapshot(machine, currentSnapshot);
  const [nextSnapshot, executableActions] = transition(machine, snapshot, {
    type: eventName,
  });
  checkSnapshot(nextSnapshot);
  return { nextSnapshot, executableActions };
}

function withActiveAncestors(activeStatePaths: ReadonlySet<string>): Set<string> {
  const paths = new Set<string>([""]);
  for (const activePath of activeStatePaths) {
    paths.add(activePath);
    const parts = activePath.split(".");
    for (let i = 1; i < parts.length; i += 1) {
      paths.add(parts.slice(0, i).join("."));
    }
  }
  return paths;
}

function isDescendantPath(ancestor: string, candidate: string): boolean {
  if (ancestor === candidate) return false;
  if (ancestor === "") return candidate.length > 0;
  return candidate.startsWith(`${ancestor}.`);
}

function isDescendantNode(
  child: SimulationStateNode,
  parent: SimulationStateNode | undefined,
): boolean {
  let marker: SimulationStateNode = child;
  while (marker.parent && marker.parent !== parent) {
    marker = marker.parent;
  }
  return marker.parent === parent;
}

function findLeastCommonAncestor(
  nodes: readonly SimulationStateNode[],
): SimulationStateNode | undefined {
  const [head, ...tail] = nodes;
  if (!head) return undefined;
  let ancestor = head.parent;
  while (ancestor) {
    if (tail.every((node) => isDescendantNode(node, ancestor))) return ancestor;
    ancestor = ancestor.parent;
  }
  return undefined;
}

function getEffectiveTargets(
  item: SimulationTransition,
  historyValue: MachineSnapshot["historyValue"],
): SimulationStateNode[] {
  if (!item.target?.length) return [];
  const out = new Set<SimulationStateNode>();
  const seenHistory = new Set<string>();
  const visit = (nodes: readonly SimulationStateNode[]) => {
    for (const node of nodes) {
      if (node.type === "history") {
        if (seenHistory.has(node.id)) continue;
        seenHistory.add(node.id);
        const remembered = historyValue[node.id];
        if (remembered?.length) {
          visit(remembered as readonly SimulationStateNode[]);
        } else if (node.parent) {
          const defaultTargets = node.parent.initial?.target;
          if (defaultTargets?.length) {
            visit(defaultTargets as readonly SimulationStateNode[]);
          } else {
            out.add(node.parent);
          }
        }
      } else {
        out.add(node);
      }
    }
  };
  visit(item.target);
  return [...out];
}

function computeTransitionExitSet(
  item: SimulationTransition,
  activeNodes: ReadonlySet<SimulationStateNode>,
  historyValue: MachineSnapshot["historyValue"],
): Set<SimulationStateNode> {
  const exited = new Set<SimulationStateNode>();
  const targets = getEffectiveTargets(item, historyValue);
  if (targets.length === 0) return exited;
  const domain =
    !item.reenter &&
    targets.every((target) => target === item.source || isDescendantNode(target, item.source))
      ? item.source
      : (findLeastCommonAncestor([...targets, item.source]) ??
        (item.reenter ? undefined : item.source.machine.root));
  if (item.reenter && item.source === domain && domain) {
    exited.add(domain);
  }
  for (const node of activeNodes) {
    if (isDescendantNode(node, domain)) {
      exited.add(node);
    }
  }
  return exited;
}

// Mirrors XState's SCXML conflict removal so parallel transitions preempted by an exit/conflicting
// transition in an earlier region are not highlighted as clickable.
function removeConflictingTransitions(
  candidates: readonly SimulationTransition[],
  activeNodes: ReadonlySet<SimulationStateNode>,
  historyValue: MachineSnapshot["historyValue"],
): SimulationTransition[] {
  if (candidates.length <= 1) return [...candidates];
  const filtered = new Map<SimulationTransition, Set<SimulationStateNode>>();
  for (const t1 of candidates) {
    const exit1 = computeTransitionExitSet(t1, activeNodes, historyValue);
    let preempted = false;
    const toRemove: SimulationTransition[] = [];
    for (const [t2, exit2] of filtered) {
      let intersects = false;
      for (const node of exit1) {
        if (exit2.has(node)) {
          intersects = true;
          break;
        }
      }
      if (intersects) {
        if (isDescendantNode(t1.source, t2.source)) {
          toRemove.push(t2);
        } else {
          preempted = true;
          break;
        }
      }
    }
    if (!preempted) {
      for (const t2 of toRemove) filtered.delete(t2);
      filtered.set(t1, exit1);
    }
  }
  return [...filtered.keys()];
}

export type SimulationEdgeStatus = "enabled" | "blocked" | "inactive";

interface SelectedTransitionRef {
  readonly sourcePath: string;
  readonly eventType: string;
  readonly transitionIndex: number;
}

export function classifySimulationEdges(
  machine: MachineInstance,
  currentSnapshot: MachineSnapshot,
  edges: readonly StatechartMermaidEdge[],
  guardValues: Readonly<Record<string, boolean>>,
): ReadonlyMap<number, SimulationEdgeStatus> {
  const resolved = resolveMachineSnapshot(machine, currentSnapshot);
  const activeStatePaths = collectActiveStatePaths(resolved.value);
  const sourcePaths = withActiveAncestors(activeStatePaths);
  const activeNodes = new Set(
    getStateNodes(machine.root, resolved.value) as readonly SimulationStateNode[],
  );

  const toRef = (item: SimulationTransition): SelectedTransitionRef => {
    const list = item.source.transitions.get(item.eventType) ?? [];
    return {
      sourcePath: item.source.path.join("."),
      eventType: item.eventType,
      transitionIndex: list.indexOf(item),
    };
  };

  const selectedByEvent = new Map<
    string,
    {
      readonly candidates: readonly SelectedTransitionRef[];
      readonly enabled: readonly SelectedTransitionRef[];
    }
  >();
  for (const edge of edges) {
    if (edge.event === null || !sourcePaths.has(edge.sourcePath) || selectedByEvent.has(edge.event))
      continue;
    let candidates: readonly SelectedTransitionRef[] = [];
    let enabled: readonly SelectedTransitionRef[] = [];
    try {
      const rawCandidates = machine.getTransitionData(resolved, { type: edge.event });
      candidates = rawCandidates.map(toRef);
      enabled = removeConflictingTransitions(rawCandidates, activeNodes, resolved.historyValue).map(
        toRef,
      );
    } catch {
      candidates = [];
      enabled = [];
    }
    selectedByEvent.set(edge.event, { candidates, enabled });
  }

  const statuses = new Map<number, SimulationEdgeStatus>();
  for (const edge of edges) {
    if (edge.event === null || !sourcePaths.has(edge.sourcePath)) {
      statuses.set(edge.edgeIndex, "inactive");
      continue;
    }
    const selection = selectedByEvent.get(edge.event);
    const isSelected =
      selection?.enabled.some(
        (hit) =>
          hit.sourcePath === edge.sourcePath &&
          hit.eventType === edge.event &&
          hit.transitionIndex === edge.transitionIndex,
      ) ?? false;
    if (isSelected) {
      statuses.set(edge.edgeIndex, "enabled");
      continue;
    }
    if (edge.guard && !(guardValues[edge.guard] ?? true)) {
      // Only mark as blocked when XState actually reaches and rejects this guard, not when an
      // active child state or an earlier alternative on the same state already selected a transition
      // (even if that candidate was later preempted by SCXML conflict resolution).
      const shadowed =
        selection?.candidates.some(
          (hit) =>
            isDescendantPath(edge.sourcePath, hit.sourcePath) ||
            (hit.sourcePath === edge.sourcePath &&
              hit.eventType === edge.event &&
              hit.transitionIndex >= 0 &&
              hit.transitionIndex < edge.transitionIndex),
        ) ?? false;
      statuses.set(edge.edgeIndex, shadowed ? "inactive" : "blocked");
      continue;
    }
    statuses.set(edge.edgeIndex, "inactive");
  }
  return statuses;
}

const SIM_EDGE_CLASSES = [
  "sakuban-sim-edge-enabled",
  "sakuban-sim-edge-blocked",
  "sakuban-sim-edge-inactive",
];
const SIM_EDGE_ATTRIBUTES = ["data-sim-event", "role", "tabindex", "aria-label", "aria-disabled"];

function clearSimulationDecoration(svg: SVGSVGElement) {
  for (const element of svg.querySelectorAll(".pele-edge, .pele-edge-label")) {
    element.classList.remove(...SIM_EDGE_CLASSES);
    for (const attribute of SIM_EDGE_ATTRIBUTES) element.removeAttribute(attribute);
  }
  for (const title of svg.querySelectorAll("title[data-sim-title]")) title.remove();
}

// A wrapped label is split into <tspan> lines, which drops the spaces between them.
function sameLabel(rendered: string | null | undefined, expected: string): boolean {
  return rendered?.replace(/\s+/g, "") === expected.replace(/\s+/g, "");
}

function decorateSimulationEdges(
  svg: SVGSVGElement,
  edges: readonly StatechartMermaidEdge[],
  edgeStatuses: ReadonlyMap<number, SimulationEdgeStatus>,
  labels: {
    readonly trigger: (event: string) => string;
    readonly blocked: (guard: string) => string;
  },
) {
  const edgesById = new Map(edges.map((edge) => [`edge${edge.edgeIndex}`, edge]));
  const labelsById = new Map(
    [...svg.querySelectorAll('.pele-edge-label[data-id^="edge"]')].map((element) => [
      element.getAttribute("data-id"),
      element,
    ]),
  );

  for (const edgeElement of svg.querySelectorAll('.pele-edge[data-id^="edge"]')) {
    const id = edgeElement.getAttribute("data-id") ?? "";
    const edge = edgesById.get(id);
    const labelElement = labelsById.get(id);
    const elements = labelElement ? [edgeElement, labelElement] : [edgeElement];
    const mark = (className: string) => {
      for (const element of elements) element.classList.add(className);
    };
    const status = edge ? (edgeStatuses.get(edge.edgeIndex) ?? "inactive") : "inactive";

    if (
      !edge ||
      edge.event === null ||
      !labelElement ||
      !sameLabel(labelElement.querySelector("text")?.textContent, edge.label) ||
      status === "inactive"
    ) {
      mark("sakuban-sim-edge-inactive");
      continue;
    }

    labelElement.setAttribute("role", "button");
    labelElement.setAttribute("tabindex", "0");
    if (status === "blocked" && edge.guard) {
      const blockedLabel = labels.blocked(edge.guard);
      mark("sakuban-sim-edge-blocked");
      labelElement.setAttribute("aria-disabled", "true");
      labelElement.setAttribute("aria-label", blockedLabel);
      const title = svg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "title");
      title.setAttribute("data-sim-title", "");
      title.textContent = blockedLabel;
      labelElement.append(title);
      continue;
    }

    mark("sakuban-sim-edge-enabled");
    for (const element of elements) element.setAttribute("data-sim-event", edge.event);
    labelElement.setAttribute("aria-label", labels.trigger(edge.event));
  }
}

function simulationEventFrom(target: EventTarget): string | null {
  return (target as Element).closest("[data-sim-event]")?.getAttribute("data-sim-event") ?? null;
}

export default function SakubanStatechartSimulator({
  config,
  guards,
  actions,
}: SakubanStatechartSimulatorProps) {
  const gt = useGT();
  const [chartMode, setChartMode] = useState<"inspect" | "simulate">("inspect");
  // A new object for every drawn SVG, so the decoration effect runs again after each redraw.
  const [svgApi, setSvgApi] = useState<MermaidSvgApi | null>(null);
  const refocusEventRef = useRef<string | null>(null);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [guardValues, setGuardValues] = useState<Record<string, boolean>>({});
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    onError: () => {
      toastManager.add({ type: "error", title: gt`Could not copy trace` });
    },
  });

  const machineResult = (() => {
    try {
      const machine = buildSimulationMachine(config, guards, actions, guardValues);
      const [initialSnapshot] = initialTransition(machine);
      checkSnapshot(initialSnapshot);
      return { ok: true as const, machine, initialSnapshot };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error ? error.message : gt`Failed to initialize statechart simulator.`,
      };
    }
  })();

  const [session, setSession] = useState<{
    readonly config: DeclarativeStatechart;
    readonly snapshot: MachineSnapshot | null;
    readonly trace: readonly TraceEntry[];
    readonly transitionError: string | null;
  }>({
    config,
    snapshot: null,
    trace: [],
    transitionError: null,
  });

  const activeSession =
    session.config === config
      ? session
      : { config, snapshot: null, trace: [], transitionError: null };

  const currentSnapshot = machineResult.ok
    ? (activeSession.snapshot ?? machineResult.initialSnapshot)
    : null;

  const activeStatePaths = currentSnapshot
    ? collectActiveStatePaths(currentSnapshot.value)
    : new Set<string>();

  const availableEvents = collectAvailableEvents(config, activeStatePaths);

  const simulating = chartMode === "simulate";
  const mermaid = buildStatechartMermaid(config, simulating ? activeStatePaths : undefined);
  const edgeStatuses =
    simulating && machineResult.ok && currentSnapshot
      ? classifySimulationEdges(machineResult.machine, currentSnapshot, mermaid.edges, guardValues)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- decorates rendered Pele SVG transition labels for interactive simulation mode
  useEffect(() => {
    const svg = svgApi?.svg;
    // Just after a redraw this still holds the replaced SVG; the new one follows in the next run.
    if (!svg?.isConnected) return;
    clearSimulationDecoration(svg);
    if (!simulating || !edgeStatuses) return;
    decorateSimulationEdges(svg, mermaid.edges, edgeStatuses, {
      trigger: (event) => gt`Trigger ${event}`,
      blocked: (guard) => gt`Blocked by guard: ${guard}`,
    });

    // A step redraws the SVG, which drops keyboard focus from the label that triggered it.
    const refocusEvent = refocusEventRef.current;
    refocusEventRef.current = null;
    if (refocusEvent === null || svg.contains(svg.ownerDocument.activeElement)) return;
    const targets = [...svg.querySelectorAll<SVGGElement>(".pele-edge-label[data-sim-event]")];
    const target =
      targets.find((element) => element.getAttribute("data-sim-event") === refocusEvent) ??
      targets[0];
    if (target) {
      target.focus({ preventScroll: true });
    } else {
      resetButtonRef.current?.focus({ preventScroll: true });
    }
  }, [simulating, mermaid.edges, edgeStatuses, gt, svgApi, resetButtonRef]);

  if (!machineResult.ok) {
    return (
      <SakubanInlineAlert
        variant="error"
        message={
          <T>
            Unable to simulate statechart: <Var>{machineResult.error}</Var>
          </T>
        }
      />
    );
  }

  const handleTriggerEvent = (eventName: string) => {
    if (!currentSnapshot) return;
    try {
      const { nextSnapshot, executableActions } = stepSimulationSnapshot(
        machineResult.machine,
        currentSnapshot,
        eventName,
      );
      const entryId = activeSession.trace.length + 1;
      const actionCounts = new Map<string, number>();
      const firedActions = executableActions
        .map((action) => String(action.type))
        .filter((type) => !type.startsWith("xstate."))
        .map((name) => {
          const count = (actionCounts.get(name) ?? 0) + 1;
          actionCounts.set(name, count);
          return { key: `${entryId}-${name}-${count}`, name };
        });
      const entry: TraceEntry = {
        id: entryId,
        from: formatStateValue(currentSnapshot.value),
        event: eventName,
        to: formatStateValue(nextSnapshot.value),
        actions: firedActions,
      };
      setSession({
        config,
        snapshot: nextSnapshot,
        trace: [...activeSession.trace, entry],
        transitionError: null,
      });
    } catch (error) {
      setSession({
        config,
        snapshot: currentSnapshot,
        trace: activeSession.trace,
        transitionError: error instanceof Error ? error.message : gt`Transition failed.`,
      });
    }
  };

  const handleChartClick = (event: MouseEvent<HTMLDivElement>) => {
    const eventName = simulationEventFrom(event.target);
    if (eventName === null) return;
    event.preventDefault();
    handleTriggerEvent(eventName);
  };

  const handleChartKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const eventName = simulationEventFrom(event.target);
    if (eventName === null) return;
    event.preventDefault();
    refocusEventRef.current = eventName;
    handleTriggerEvent(eventName);
  };

  const handleReset = () => {
    setSession({
      config,
      snapshot: machineResult.initialSnapshot,
      trace: [],
      transitionError: null,
    });
  };

  const handleCopyTrace = () => {
    const text = activeSession.trace
      .map(
        (entry) =>
          `${entry.from} -> ${entry.event} -> ${entry.to}${
            entry.actions.length > 0 ? ` [${entry.actions.map((a) => a.name).join(", ")}]` : ""
          }`,
      )
      .join("\n");
    copyToClipboard(text);
  };

  const toggleGuard = (name: string) => {
    setGuardValues((prev) => ({
      ...prev,
      [name]: !(prev[name] ?? true),
    }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          variant="segmented"
          aria-label={gt`Chart mode`}
          value={[chartMode]}
          onValueChange={(next) => {
            const picked = next[0];
            if (picked === "inspect" || picked === "simulate") setChartMode(picked);
          }}
        >
          <Toggle value="inspect">
            <EyeIcon />
            <T>Inspect</T>
          </Toggle>
          <Toggle value="simulate">
            <PlayIcon />
            <T>Simulate</T>
          </Toggle>
        </ToggleGroup>
        <div className="flex items-center gap-1.5">
          {simulating ? (
            <Button
              ref={resetButtonRef}
              type="button"
              variant="outline"
              size="xs"
              onClick={handleReset}
            >
              <RotateCcwIcon />
              <T>Reset</T>
            </Button>
          ) : null}
          <SharedTooltipTrigger
            label={gt`Expand diagram`}
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Expand diagram`}
                disabled={!svgApi}
                onClick={() => svgApi?.expand()}
              />
            }
          >
            <Maximize2Icon />
          </SharedTooltipTrigger>
        </div>
      </div>

      <div className="rounded-lg border border-border/60 bg-card p-4">
        <div
          data-sakuban="statechart-sim"
          onClick={simulating ? handleChartClick : undefined}
          onKeyDown={simulating ? handleChartKeyDown : undefined}
        >
          <MermaidDiagram
            source={mermaid.source}
            onExpand={setExpanded}
            interactive
            onSvgMount={setSvgApi}
          />
        </div>
        {expanded ? (
          <ExpandedImageDialog
            preview={{ images: [{ src: expanded, name: config.id }], index: 0 }}
            onClose={() => setExpanded(null)}
          />
        ) : null}
      </div>

      {simulating ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Active state</T>
              </span>
              {[...activeStatePaths].map((statePath) => (
                <Badge key={statePath} variant="info" size="sm">
                  {statePath}
                </Badge>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={activeSession.trace.length === 0}
                onClick={handleCopyTrace}
              >
                {isCopied ? <T>Copied</T> : <T>Copy trace</T>}
              </Button>
            </div>
          </div>

          {activeSession.trace.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">
              <T>Click a highlighted transition on the chart or an event below to simulate.</T>
            </p>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              <T>Events</T>
            </span>
            {availableEvents.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {availableEvents.map((eventName) => (
                  <Button
                    key={eventName}
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => handleTriggerEvent(eventName)}
                  >
                    {eventName}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">
                <T>No events available in the current state.</T>
              </p>
            )}
          </div>

          {guards.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Guards</T>
              </span>
              <div className="flex flex-wrap gap-2">
                {guards.map((name) => {
                  const enabled = guardValues[name] ?? true;
                  return (
                    <label
                      key={name}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-background px-2 py-0.5 text-xs"
                    >
                      <Checkbox checked={enabled} onCheckedChange={() => toggleGuard(name)} />
                      <span className="font-mono">{name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeSession.transitionError ? (
            <SakubanInlineAlert
              variant="error"
              message={
                <T>
                  Transition error: <Var>{activeSession.transitionError}</Var>
                </T>
              }
            />
          ) : null}

          {activeSession.trace.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Transition trace</T>
              </span>
              <ol className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-auto p-0 font-mono text-xs">
                {activeSession.trace.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center gap-1.5 rounded-sm bg-muted/40 px-2 py-1"
                  >
                    <span className="text-muted-foreground">{entry.from}</span>
                    <span className="text-muted-foreground">→</span>
                    <Badge variant="outline" size="sm">
                      {entry.event}
                    </Badge>
                    <span className="text-muted-foreground">→</span>
                    <span className="font-medium">{entry.to}</span>
                    {entry.actions.map((action) => (
                      <Badge key={action.key} variant="secondary" size="sm">
                        {action.name}
                      </Badge>
                    ))}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
