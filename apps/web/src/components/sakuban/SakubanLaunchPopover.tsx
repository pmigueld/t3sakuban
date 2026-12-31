import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  compileContext,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { useNavigate } from "@tanstack/react-router";
import { Plural, T, Var, useGT } from "gt-react";
import { ChevronDownIcon, PlayIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ComposerEffortColumn } from "~/components/chat/ComposerModelEffort";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "~/components/chat/TraitsPicker";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { resolveProviderInstanceInitials, shouldShowInstanceBadge } from "~/providerInstances";
import { sakubanEnvironment } from "~/state/sakuban";
import { useSakubanModels } from "./sakubanModels";
import { SakubanHostResourceSummary } from "./SakubanRunTelemetry";

export function SakubanLaunchPopover({
  environmentId,
  project,
  workspace,
  specDir,
  saving = false,
  launching,
  launchingSectionTitle,
  section,
  scope,
  onScopeChange,
  onStart,
  onClose,
  onOpenComposer,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly workspace: SpecWorkspace;
  readonly specDir?: string | null | undefined;
  readonly saving?: boolean;
  readonly launching: boolean;
  readonly launchingSectionTitle?: string | null | undefined;
  readonly section: Section;
  readonly scope: RunScope;
  readonly onScopeChange: (scope: RunScope) => void;
  readonly onStart: (input: {
    readonly sectionRef: string;
    readonly sectionTitle: string;
    readonly scope: RunScope;
    readonly models: ReadonlyArray<ModelSelection>;
    readonly expectedRevision?: string | undefined;
  }) => void;
  readonly onClose: () => void;
  readonly onOpenComposer: (compiledText: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const {
    instanceEntries,
    modelOptionsByInstance,
    selected,
    inspected,
    activeInstanceId,
    activeModel,
    setInspectedKey,
    setModelOptions,
    toggleModel,
    removeModel,
    clearModels,
  } = useSakubanModels(environmentId, project);
  const [pickerOpen, setPickerOpen] = useState(false);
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
      if (focusWasHere) {
        if (previous instanceof HTMLElement && previous.isConnected) {
          previous.focus({ preventScroll: true });
        } else {
          root
            ?.closest<HTMLElement>('[data-sakuban="canvas-frame"]')
            ?.focus({ preventScroll: true });
        }
      }
    };
  }, []);

  const handleStart = () => {
    if (launching || saving || !canLaunch || selected.length === 0) return;
    onStart({
      sectionRef: section.ref,
      sectionTitle: section.title,
      scope,
      models: selected.map((item) => item.selection),
      expectedRevision: compiled?.revision,
    });
  };

  const handleRemoveModel = (key: string) => {
    removeModel(key);
    window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const active = root.ownerDocument.activeElement;
      if (active === root.ownerDocument.body || !root.contains(active)) {
        const target =
          startRef.current && !startRef.current.disabled
            ? startRef.current
            : (root.querySelector<HTMLButtonElement>('[data-chat-provider-model-picker="true"]') ??
              root);
        target.focus({ preventScroll: true });
      }
    });
  };

  const handleClearModels = () => {
    clearModels();
    window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const target =
        root.querySelector<HTMLButtonElement>('[data-chat-provider-model-picker="true"]') ?? root;
      target.focus({ preventScroll: true });
    });
  };

  const controlsDisabled = launching || saving || !canLaunch;
  const displayTitle = launching && launchingSectionTitle ? launchingSectionTitle : section.title;
  const traitsInput: TraitsSelectionInput | null = inspected
    ? {
        provider: inspected.entry.driverKind,
        instanceId: inspected.entry.instanceId,
        models: inspected.entry.models,
        model: inspected.selection.model,
        modelOptions: inspected.selection.options,
        promptUltrathink: "none",
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (nextOptions) =>
          setModelOptions(inspected.selection.instanceId, inspected.selection.model, nextOptions),
      }
    : null;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={gt`Run section`}
      data-sakuban="run-window"
      className="flex flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-popover/95 p-3.5 shadow-xl backdrop-blur-md focus:outline-none"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <PlayIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-xs font-semibold text-foreground">
            <T context="verb, start agents on this spec section">Run</T> · {displayTitle}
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
            workspaceCwd={project.workspaceRoot}
            activeInstanceId={activeInstanceId}
            model={activeModel}
            selectedModels={selected.map((item) => item.selection)}
            onToggleModel={toggleModel}
            onInspectModel={(instanceId, model) => setInspectedKey(`${instanceId}:${model}`)}
            onInstanceModelChange={toggleModel}
            multiSelect
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            effortColumn={<ComposerEffortColumn traits={traitsInput} />}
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
              {selected.map((item) => {
                const showBadge = shouldShowInstanceBadge(item.entry, instanceEntries);
                const badgeText = showBadge
                  ? resolveProviderInstanceInitials(item.entry, instanceEntries)
                  : undefined;
                const accessibleModelName = showBadge
                  ? `${item.label} (${item.entry.displayName})`
                  : item.label;
                const configureModelName = item.effortLabel
                  ? `${accessibleModelName}, ${item.effortLabel}`
                  : accessibleModelName;
                return (
                  <span
                    key={item.key}
                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/40 py-0.5 ps-1.5 pe-1 text-xs text-foreground"
                  >
                    <button
                      type="button"
                      disabled={controlsDisabled}
                      onClick={() => {
                        setInspectedKey(item.key);
                        setPickerOpen(true);
                      }}
                      aria-label={gt`Configure ${{ model: configureModelName }}`}
                      className="inline-flex min-w-0 items-center gap-1 rounded-sm text-left transition-colors hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                    >
                      <ProviderInstanceIcon
                        driverKind={item.entry.driverKind}
                        displayName={item.entry.displayName}
                        accentColor={item.entry.accentColor}
                        acpRegistryAgentId={item.entry.acpRegistryAgentId}
                        acpRegistryIconUrl={item.entry.acpRegistryIconUrl}
                        showBadge={showBadge}
                        badgeText={badgeText}
                        size="compact"
                        indicatorBackground="var(--muted)"
                        className="size-3.5"
                        iconClassName="size-3.5"
                      />
                      <span className="truncate">{item.label}</span>
                      {item.effortLabel ? (
                        <span className="shrink-0 text-muted-foreground">· {item.effortLabel}</span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      disabled={controlsDisabled}
                      onClick={() => handleRemoveModel(item.key)}
                      aria-label={gt`Remove ${{ model: accessibleModelName }}`}
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                );
              })}
              {selected.length > 1 ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={controlsDisabled}
                  onClick={handleClearModels}
                >
                  <T context="verb, clears the selected models">Clear</T>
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
          onClick={handleStart}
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
