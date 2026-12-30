import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  compileContext,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { Plural, T, Var, useGT } from "gt-react";
import { PlayIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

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
  const { options, selected, toggle } = useSakubanModels(environmentId);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to Start on open and back on close, so the board keeps its keys
  useEffect(() => {
    const root = rootRef.current;
    const previous = root?.ownerDocument.activeElement;
    startRef.current?.focus({ preventScroll: true });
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
      models: selected.map((option) => option.selection),
      expectedRevision: compiled?.revision,
      onRevisionMismatch,
    });
    if (result.createdThreadIds.length > 0) onLaunched();
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={gt`Start a run`}
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-popover p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <ToggleGroup
            aria-label={gt`Run scope`}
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
        <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Close`} onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      {options.length === 0 ? (
        <span className="text-xs text-muted-foreground">
          <T>No models available on this machine.</T>
        </span>
      ) : (
        <div role="group" aria-label={gt`Models`} className="flex flex-wrap gap-1">
          {options.map((option) => (
            <Toggle
              key={option.key}
              variant="outline"
              size="segmented"
              pressed={selected.some((other) => other.key === option.key)}
              onPressedChange={() => toggle(option.key)}
            >
              {option.label}
            </Toggle>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          ref={startRef}
          size="xs"
          disabled={launching || saving || !canLaunch || selected.length === 0}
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
          <Button size="xs" variant="ghost" onClick={() => onOpenComposer(compiled.text)}>
            <SquarePenIcon />
            <T>Open in composer</T>
          </Button>
        ) : null}
      </div>

      <SakubanHostResourceSummary environmentId={environmentId} />
    </div>
  );
}
