import {
  statechartToMermaid,
  type DeclarativeStateNode,
  type DeclarativeStatechart,
} from "@t3tools/shared/sakuban";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";
import { createMachine, initialTransition, transition } from "xstate";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { MermaidDiagram } from "../chat/MermaidDiagram";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import { SakubanInlineAlert } from "./SakubanAuxPanel";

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

function checkSnapshot(snapshot: MachineSnapshot) {
  if (snapshot.status === "error") throw snapshot.error;
}

export function stepSimulationSnapshot(
  machine: MachineInstance,
  currentSnapshot: MachineSnapshot,
  eventName: string,
) {
  const historyValue = Object.fromEntries(
    Object.entries(currentSnapshot.historyValue).map(([id, nodes]) => [
      id,
      nodes.map((node) => machine.getStateNodeById(node.id)),
    ]),
  );
  // XState consults the snapshot's machine for guard implementations; remap history nodes to it.
  const snapshot = machine.resolveState({
    value: currentSnapshot.value,
    context: currentSnapshot.context,
    historyValue,
  });
  const [nextSnapshot, executableActions] = transition(machine, snapshot, {
    type: eventName,
  });
  checkSnapshot(nextSnapshot);
  return { nextSnapshot, executableActions };
}

export default function SakubanStatechartSimulator({
  config,
  guards,
  actions,
}: SakubanStatechartSimulatorProps) {
  const gt = useGT();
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

  const mermaidSource = statechartToMermaid(config, activeStatePaths);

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
      <div className="rounded-lg border border-border/60 bg-card p-4">
        <MermaidDiagram source={mermaidSource} onExpand={setExpanded} />
        {expanded ? (
          <ExpandedImageDialog
            preview={{ images: [{ src: expanded, name: config.id }], index: 0 }}
            onClose={() => setExpanded(null)}
          />
        ) : null}
      </div>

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
            <Button type="button" variant="outline" size="xs" onClick={handleReset}>
              <T>Reset</T>
            </Button>
          </div>
        </div>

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
    </div>
  );
}
