import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

export function createSakubanEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const fileLane = {
    scheduler,
    concurrency: {
      mode: "serial",
      key: ({
        environmentId,
        input,
      }: {
        environmentId: string;
        input: { projectId: string; path: string };
      }) => `${environmentId}:${input.projectId}:${input.path}`,
    },
  } as const;
  return {
    workspaceQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:workspace",
      tag: WS_METHODS.sakubanGetWorkspace,
      staleTimeMs: 3_000,
      idleTtlMs: 60_000,
    }),
    threadProposalsQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:proposals",
      tag: WS_METHODS.sakubanGetThreadProposals,
      staleTimeMs: 5_000,
      idleTtlMs: 60_000,
    }),
    threadSpecDiffQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:thread-spec-diff",
      tag: WS_METHODS.sakubanGetThreadSpecDiff,
      staleTimeMs: 5_000,
      idleTtlMs: 60_000,
    }),
    threadTelemetryQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:thread-telemetry",
      tag: WS_METHODS.sakubanGetThreadTelemetry,
      staleTimeMs: 5_000,
      idleTtlMs: 60_000,
    }),
    sectionHistoryQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:history",
      tag: WS_METHODS.sakubanGetSectionHistory,
      staleTimeMs: 10_000,
      idleTtlMs: 60_000,
    }),
    compileContextQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:context",
      tag: WS_METHODS.sakubanCompileContext,
      staleTimeMs: 5_000,
      idleTtlMs: 60_000,
    }),
    readStatechartQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sakuban:read-statechart",
      tag: WS_METHODS.sakubanReadStatechart,
      staleTimeMs: 3_000,
      idleTtlMs: 60_000,
    }),
    writeChapter: createEnvironmentRpcCommand(runtime, {
      ...fileLane,
      label: "environment-data:sakuban:write-chapter",
      tag: WS_METHODS.sakubanWriteChapter,
    }),
    deleteChapter: createEnvironmentRpcCommand(runtime, {
      ...fileLane,
      label: "environment-data:sakuban:delete-chapter",
      tag: WS_METHODS.sakubanDeleteChapter,
    }),
    renameChapter: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sakuban:rename-chapter",
      tag: WS_METHODS.sakubanRenameChapter,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.projectId}`,
      },
    }),
    writeDiagram: createEnvironmentRpcCommand(runtime, {
      ...fileLane,
      label: "environment-data:sakuban:write-diagram",
      tag: WS_METHODS.sakubanWriteDiagram,
    }),
    writeStatechart: createEnvironmentRpcCommand(runtime, {
      ...fileLane,
      label: "environment-data:sakuban:write-statechart",
      tag: WS_METHODS.sakubanWriteStatechart,
    }),
    deleteArtifact: createEnvironmentRpcCommand(runtime, {
      ...fileLane,
      label: "environment-data:sakuban:delete-artifact",
      tag: WS_METHODS.sakubanDeleteArtifact,
    }),
    prepareLaunch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sakuban:prepare-launch",
      tag: WS_METHODS.sakubanPrepareLaunch,
    }),
    checkpoint: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sakuban:checkpoint",
      tag: WS_METHODS.sakubanCheckpoint,
    }),
    launchThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sakuban:launch-thread",
      tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
    }),
  };
}

export type SakubanEnvironmentAtoms = ReturnType<typeof createSakubanEnvironmentAtoms>;
