import { useAtomValue } from "@effect/atom-react";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, Var, useGT, useMessages } from "gt-react";
import { CpuIcon, HardDriveIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { isPageInView, subscribePageInView } from "~/lib/documentActivity";
import { formatBytes } from "~/lib/formatBytes";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("sakuban:host-resources:idle"));

const IDLE_THREAD_DETAIL_ATOM = Atom.make(EMPTY_ENVIRONMENT_THREAD_STATE).pipe(
  Atom.withLabel("sakuban:thread-detail:idle"),
);

function pressureToneClass(level: HostPressureLevel | undefined): string {
  if (level === "severe") return "text-error-foreground";
  if (level === "elevated") return "text-warning-foreground";
  return "text-muted-foreground";
}

function formatRunElapsed(elapsedMs: number, m: ReturnType<typeof useMessages>): string {
  if (elapsedMs < 60_000) {
    return `${Math.max(1, Math.round(elapsedMs / 1000))}s`;
  }
  return formatDuration(elapsedMs, m);
}

export function SakubanHostResourceSummary({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const view = useOwnerWindow();
  const inView = useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
  const result = useAtomValue(
    inView
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );

  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;

  const usedMemory = sample.totalMemoryBytes - sample.availableMemoryBytes;
  const storage = summarizeHostStorage(sample);
  const cpuPercent = sample.cpuUtilization === null ? null : percentOf(sample.cpuUtilization);

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/60 pt-2 text-2xs tabular-nums">
      <span className={cn("inline-flex items-center gap-1", pressureToneClass(pressure?.cpu))}>
        <CpuIcon className="size-3 shrink-0" />
        {cpuPercent !== null ? (
          <T>
            CPU <Var>{cpuPercent}</Var>%
          </T>
        ) : null}
        <span className={pressureToneClass(pressure?.memory)}>
          <T>
            RAM <Var>{formatBytes(usedMemory)}</Var> /{" "}
            <Var>{formatBytes(sample.totalMemoryBytes)}</Var>
          </T>
        </span>
      </span>
      {storage !== null ? (
        <span className={cn("inline-flex items-center gap-1", pressureToneClass(pressure?.disk))}>
          <HardDriveIcon className="size-3 shrink-0" />
          <T>
            Disk <Var>{formatBytes(storage.primary.freeBytes)}</Var> free
          </T>
        </span>
      ) : null}
    </div>
  );
}

export function SakubanRunMetrics({
  thread,
  variant = "compact",
  subscribeDetail = true,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly variant?: "compact" | "detailed";
  readonly subscribeDetail?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const nowMinute = useNowMinute();

  const detailState: EnvironmentThreadState = useAtomValue(
    subscribeDetail
      ? environmentThreadDetails.stateAtom({
          environmentId: thread.environmentId,
          threadId: thread.id,
        })
      : IDLE_THREAD_DETAIL_ATOM,
  );
  const detail = Option.getOrNull(detailState.data);
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(thread.environmentId),
  );

  const latestDetailRun = detail?.runs.at(-1) ?? null;
  const startedAt =
    thread.latestRun?.startedAt ??
    (latestDetailRun?.startedAt ? DateTime.formatIso(latestDetailRun.startedAt) : null) ??
    thread.runtime?.activityStartedAt ??
    null;
  const completedAt =
    (latestDetailRun?.completedAt ? DateTime.formatIso(latestDetailRun.completedAt) : null) ??
    thread.latestRun?.completedAt ??
    null;
  const isRunning =
    thread.latestRun?.status === "running" ||
    thread.runtime?.status === "running" ||
    latestDetailRun?.status === "running";

  let runtimeLabel: string | null = null;
  if (startedAt !== null) {
    const startMs = Date.parse(startedAt);
    const nowMs = Date.parse(`${nowMinute}:00Z`);
    const endMs =
      completedAt !== null
        ? Date.parse(completedAt)
        : isRunning && Number.isFinite(nowMs)
          ? Math.max(startMs, nowMs)
          : Number.NaN;
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      runtimeLabel = formatRunElapsed(endMs - startMs, m);
    }
  }

  let tokenSnapshot = null;
  if (detail !== null) {
    const turns = keptProviderTurns(detail);
    const activeProviderThread =
      detail.providerThreads.find(
        (entry) => entry.providerInstanceId === detail.thread.modelSelection.instanceId,
      ) ??
      detail.providerThreads[0] ??
      null;
    const liveUsage = latestProviderTurnTokenUsage(turns, detail, activeProviderThread);
    tokenSnapshot = deriveLatestContextWindowSnapshot([], liveUsage, activeProviderThread);
  }

  const reportedTokens =
    tokenSnapshot !== null && tokenSnapshot.usedTokens > 0
      ? formatContextWindowTokens(tokenSnapshot.usedTokens, locale)
      : null;

  const activeAgent =
    pressure?.heaviestAgents.find((entry) => entry.threadId === thread.id) ?? null;
  const computeLabel =
    activeAgent !== null
      ? activeAgent.cpuCores !== null
        ? `${activeAgent.cpuCores.toFixed(1)}c · ${formatBytes(activeAgent.memoryBytes)}`
        : formatBytes(activeAgent.memoryBytes)
      : null;

  if (runtimeLabel === null && reportedTokens === null && computeLabel === null) {
    return null;
  }

  if (variant === "detailed") {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground tabular-nums">
        {runtimeLabel !== null ? (
          <span>
            <T>
              Runtime{" "}
              <span className="font-medium text-foreground">
                <Var>{runtimeLabel}</Var>
              </span>
            </T>
          </span>
        ) : null}
        {reportedTokens !== null ? (
          <span>
            <T>
              Tokens{" "}
              <span className="font-medium text-foreground">
                <Var>{reportedTokens}</Var>
              </span>
            </T>
            {tokenSnapshot?.inputTokens !== null &&
            tokenSnapshot?.inputTokens !== undefined &&
            tokenSnapshot.outputTokens !== null &&
            tokenSnapshot.outputTokens !== undefined ? (
              <span className="ms-1 text-muted-foreground/80">
                <T>
                  (<Var>{formatContextWindowTokens(tokenSnapshot.inputTokens, locale)}</Var> in /{" "}
                  <Var>{formatContextWindowTokens(tokenSnapshot.outputTokens, locale)}</Var> out)
                </T>
              </span>
            ) : null}
          </span>
        ) : null}
        {computeLabel !== null ? (
          <span>
            <T>
              Compute{" "}
              <span className="font-medium text-foreground">
                <Var>{computeLabel}</Var>
              </span>
            </T>
          </span>
        ) : null}
      </div>
    );
  }

  const parts: Array<string> = [];
  if (runtimeLabel !== null) parts.push(runtimeLabel);
  if (reportedTokens !== null) parts.push(gt`${{ tokens: reportedTokens }} tok`);
  if (computeLabel !== null) parts.push(computeLabel);

  const tooltipLines: Array<string> = [];
  if (runtimeLabel !== null) tooltipLines.push(gt`Runtime: ${{ value: runtimeLabel }}`);
  if (reportedTokens !== null) tooltipLines.push(gt`Tokens: ${{ value: reportedTokens }}`);
  if (computeLabel !== null) tooltipLines.push(gt`Compute: ${{ value: computeLabel }}`);

  return (
    <SharedTooltipTrigger
      label={tooltipLines.join(" · ")}
      render={
        <span className="hidden shrink-0 text-2xs text-muted-foreground tabular-nums @2xs:inline">
          {parts.join(" · ")}
        </span>
      }
    />
  );
}
