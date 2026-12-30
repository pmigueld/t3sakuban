import { useAtomValue } from "@effect/atom-react";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { RuntimeSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import type { SakubanThreadRunTelemetry } from "@t3tools/contracts/sakuban";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, Var, useGT } from "gt-react";
import { CpuIcon, HardDriveIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { AgentElapsed } from "~/components/chat/AgentElapsed";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { isPageInView, subscribePageInView } from "~/lib/documentActivity";
import { formatBytes } from "~/lib/formatBytes";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("sakuban:host-resources:idle"));

function pressureToneClass(level: HostPressureLevel | undefined): string {
  if (level === "severe") return "text-error-foreground";
  if (level === "elevated") return "text-warning-foreground";
  return "text-muted-foreground";
}

function toElapsedStatus(status: string | null | undefined): RuntimeSubagentStatus {
  switch (status) {
    case "preparing":
    case "starting":
    case "running":
      return "running";
    case "queued":
    case "pending":
      return "pending";
    case "waiting_input":
    case "waiting":
      return "waiting";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    default:
      return "completed";
  }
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
      <span className="font-medium text-muted-foreground">
        <T>Host</T>
      </span>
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
  telemetry,
  variant = "compact",
}: {
  readonly thread: EnvironmentThreadShell;
  readonly telemetry?: SakubanThreadRunTelemetry | null | undefined;
  readonly variant?: "compact" | "detailed";
}) {
  const gt = useGT();
  const locale = useFormattingLocale();

  const matchedTelemetry =
    telemetry !== null &&
    telemetry !== undefined &&
    (thread.latestRun === null ||
      telemetry.runId === null ||
      telemetry.runId === thread.latestRun.runId)
      ? telemetry
      : null;

  const useTelemetryTimes =
    thread.latestRun?.startedAt == null && matchedTelemetry?.startedAt != null;
  const startedAt = useTelemetryTimes
    ? matchedTelemetry.startedAt
    : (thread.latestRun?.startedAt ?? thread.runtime?.activityStartedAt ?? null);
  const completedAt = useTelemetryTimes
    ? matchedTelemetry.completedAt
    : (thread.latestRun?.completedAt ?? matchedTelemetry?.completedAt ?? null);
  const status = toElapsedStatus(thread.latestRun?.status ?? thread.runtime?.status ?? "completed");
  const hasRuntime = startedAt !== null;

  const hasValidUsage =
    matchedTelemetry !== null &&
    matchedTelemetry.usageStatus !== null &&
    matchedTelemetry.usageStatus !== "unavailable";
  const totalTokens = hasValidUsage
    ? (matchedTelemetry.inputTokens ?? 0) + (matchedTelemetry.outputTokens ?? 0)
    : 0;
  const isPartialUsage = hasValidUsage && matchedTelemetry.usageStatus === "partial";
  const formattedTokens = totalTokens > 0 ? formatContextWindowTokens(totalTokens, locale) : null;
  const compactTokens =
    formattedTokens !== null ? (isPartialUsage ? `~${formattedTokens}` : formattedTokens) : null;

  const computeParts: Array<string> = [];
  if (matchedTelemetry?.cpuCores !== null && matchedTelemetry?.cpuCores !== undefined) {
    computeParts.push(gt`${{ cores: matchedTelemetry.cpuCores.toFixed(1) }} CPU`);
  }
  if (matchedTelemetry?.memoryBytes !== null && matchedTelemetry?.memoryBytes !== undefined) {
    computeParts.push(formatBytes(matchedTelemetry.memoryBytes));
  }
  const computeLabel = computeParts.length > 0 ? computeParts.join(" · ") : null;

  if (!hasRuntime && formattedTokens === null && computeLabel === null) {
    return null;
  }

  if (variant === "detailed") {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground tabular-nums">
        {hasRuntime ? (
          <span>
            <T>
              Runtime{" "}
              <span className="font-medium text-foreground">
                <AgentElapsed
                  environmentId={thread.environmentId}
                  agent={{ status, startedAt, completedAt }}
                />
              </span>
            </T>
          </span>
        ) : null}
        {formattedTokens !== null ? (
          <span>
            <T>
              Tokens{" "}
              <span className="font-medium text-foreground">
                <Var>{isPartialUsage ? `~${formattedTokens}` : formattedTokens}</Var>
              </span>
            </T>
            {isPartialUsage ? (
              <span className="ms-1 text-muted-foreground/80">
                <T>(partial)</T>
              </span>
            ) : null}
            {matchedTelemetry?.inputTokens !== null &&
            matchedTelemetry?.inputTokens !== undefined &&
            matchedTelemetry.outputTokens !== null &&
            matchedTelemetry.outputTokens !== undefined ? (
              <span className="ms-1 text-muted-foreground/80">
                <T>
                  (<Var>{formatContextWindowTokens(matchedTelemetry.inputTokens, locale)}</Var> in /{" "}
                  <Var>{formatContextWindowTokens(matchedTelemetry.outputTokens, locale)}</Var> out)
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

  return (
    <span className="hidden shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums @3xs:inline-flex">
      {hasRuntime ? (
        <AgentElapsed
          environmentId={thread.environmentId}
          agent={{ status, startedAt, completedAt }}
          compact
        />
      ) : null}
      {compactTokens !== null ? (
        <>
          {hasRuntime ? <span aria-hidden>·</span> : null}
          <span>
            <T>
              <Var>{compactTokens}</Var> tok
            </T>
          </span>
        </>
      ) : null}
      {computeLabel !== null ? (
        <>
          {hasRuntime || compactTokens !== null ? <span aria-hidden>·</span> : null}
          <span>{computeLabel}</span>
        </>
      ) : null}
    </span>
  );
}
