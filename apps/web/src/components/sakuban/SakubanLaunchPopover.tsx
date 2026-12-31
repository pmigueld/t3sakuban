import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  compileContext,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { useNavigate } from "@tanstack/react-router";
import { Plural, T, Var, useGT } from "gt-react";
import { ChevronDownIcon, PlayIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { sakubanEnvironment } from "~/state/sakuban";
import { useSakubanModels } from "./sakubanModels";
import { SakubanHostResourceSummary } from "./SakubanRunTelemetry";
import { useSakubanLaunch } from "./useSakubanLaunch";

export function SakubanLaunchPopover({
  environmentId,
  projectId,
  workspaceRoot,
  workspace,
  specDir,
  saving = false,
  section,
  scope,
  onScopeChange,
  onLaunched,
  onRevisionMismatch,
  onClose,
  onOpenComposer,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly workspace: SpecWorkspace;
  readonly specDir?: string | null | undefined;
  readonly saving?: boolean;
  readonly section: Section;
  readonly scope: RunScope;
  readonly onScopeChange: (scope: RunScope) => void;
  readonly onLaunched: () => void;
  readonly onRevisionMismatch?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onOpenComposer: (compiledText: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const {
    instanceEntries,
    modelOptionsByInstance,
    selected,
    activeInstanceId,
    activeModel,
    toggleModel,
    removeModel,
    clearModels,
  } = useSakubanModels(environmentId, projectId);
  const { launch, launching } = useSakubanLaunch({ environmentId, projectId });
  const canPrepareLaunch = useAtomValue(
    sakubanEnvironment.prepareLaunch.permissionAtom(environmentId),
  );
  const canLaunchThread = useAtomValue(
    sakubanEnvironment.launchThread.permissionAtom(environmentId),
  );
  const canLaunch = canPrepareLaunch && canLaunchThread;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const startRef = useRef<HTMLButtonElement | null>(null);
  const compiled = compileContext(workspace, section.ref, scope, specDir ? { specDir } : undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to Start (or picker trigger) on open and back on close, so the board keeps its keys
  useEffect(() => {
    const root = rootRef.current;
    const previous = root?.ownerDocument.activeElement;
    const target =
      startRef.current && !startRef.current.disabled
        ? startRef.current
        : (root?.querySelector<HTMLButtonElement>('[data-chat-provider-model-picker="true"]') ??
          root);
    target?.focus({ preventScroll: true });
    return () => {
      const active = root?.ownerDocument.activeElement;
      const focusWasHere = active === root?.ownerDocument.body || root?.contains(active ?? null);
      if (focusWasHere && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);

  const handleStart = async () => {
    if (launching || saving || !canLaunch || selected.length === 0) return;
    const result = await launch({
      sectionRef: section.ref,
      scope,
      models: selected.map((item) => item.selection),
      expectedRevision: compiled?.revision,
      onRevisionMismatch,
    });
    if (result.createdThreadIds.length > 0) onLaunched();
  };

  const controlsDisabled = launching || saving || !canLaunch;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={gt`Run section`}
      data-sakuban="run-window"
      className="flex flex-col gap-3 rounded-xl border border-border bg-popover/95 p-3.5 shadow-xl backdrop-blur-md focus:outline-none"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <PlayIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-xs font-semibold text-foreground">
            <T>Run</T> · {section.title}
          </span>
        </div>
        <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Close`} onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <ToggleGroup
          aria-label={gt`Run scope`}
          disabled={controlsDisabled}
          value={[scope]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "slice" || value === "chain") onScopeChange(value);
          }}
        >
          <SharedTooltipTrigger render={<Toggle value="slice" />} label={<T>This section</T>}>
            <T context="run scope: one section only">Slice</T>
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={<Toggle value="chain" />}
            label={<T>This section and everything beneath it</T>}
          >
            <T context="run scope: a section and all its subsections">Chain</T>
          </SharedTooltipTrigger>
        </ToggleGroup>
        {compiled ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            <T>
              <Plural
                n={compiled.includedRefs.length}
                one={
                  <>
                    <Var>{compiled.includedRefs.length}</Var> section
                  </>
                }
              >
                <Var>{compiled.includedRefs.length}</Var> sections
              </Plural>
            </T>
          </span>
        ) : null}
      </div>

      {activeInstanceId === null ? (
        <span className="text-xs text-muted-foreground">
          <T>No models available on this machine.</T>
        </span>
      ) : (
        <div className="flex flex-col gap-2">
          <ProviderModelPicker
            environmentId={environmentId}
            workspaceCwd={workspaceRoot}
            activeInstanceId={activeInstanceId}
            model={activeModel}
            selectedModels={selected.map((item) => item.selection)}
            onToggleModel={toggleModel}
            onInstanceModelChange={toggleModel}
            multiSelect
            lockedProvider={null}
            instanceEntries={instanceEntries}
            modelOptionsByInstance={modelOptionsByInstance}
            popupSide="top"
            popupAlign="end"
            settingLabel={gt`Models`}
            triggerClassName="w-full max-w-none sm:max-w-none text-left border border-border/70 bg-muted/40"
            triggerSuffix={<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />}
            disabled={controlsDisabled}
            onOpenProviderSetup={(instanceId) =>
              void navigate({
                to: "/settings/providers",
                search: { environmentId, instanceId },
              })
            }
          />
          {selected.length > 0 ? (
            <div className="flex max-h-28 flex-wrap items-center gap-1 overflow-y-auto">
              {selected.map((item) => (
                <span
                  key={item.key}
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/40 py-0.5 ps-1.5 pe-1 text-xs text-foreground"
                >
                  <ProviderInstanceIcon
                    driverKind={item.entry.driverKind}
                    displayName={item.entry.displayName}
                    accentColor={item.entry.accentColor}
                    acpRegistryAgentId={item.entry.acpRegistryAgentId}
                    acpRegistryIconUrl={item.entry.acpRegistryIconUrl}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                  <span className="truncate">{item.label}</span>
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => removeModel(item.key)}
                    aria-label={gt`Remove ${{ model: item.label }}`}
                    className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                  >
                    <XIcon className="size-3" />
                  </button>
                </span>
              ))}
              {selected.length > 1 ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={controlsDisabled}
                  onClick={clearModels}
                >
                  <T>Clear</T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          ref={startRef}
          size="xs"
          disabled={controlsDisabled || selected.length === 0}
          onClick={() => void handleStart()}
        >
          <PlayIcon />
          {launching ? (
            <T>Starting…</T>
          ) : selected.length > 1 ? (
            <T>
              Start <Var>{selected.length}</Var> runs
            </T>
          ) : (
            <T context="button: start one agent run">Start</T>
          )}
        </Button>
        {compiled ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={launching || saving}
            onClick={() => onOpenComposer(compiled.text)}
          >
            <SquarePenIcon />
            <T>Open in composer</T>
          </Button>
        ) : null}
      </div>

      <SakubanHostResourceSummary environmentId={environmentId} />
    </div>
  );
}
