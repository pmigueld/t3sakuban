import { createSakubanEnvironmentAtoms } from "@t3tools/client-runtime/sakuban";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { SakubanProposalFile, SakubanThreadRunTelemetry } from "@t3tools/contracts/sakuban";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const sakubanEnvironment = createSakubanEnvironmentAtoms(connectionAtomRuntime);

const projectThreadsAtoms = Atom.family((key: string) => {
  const { environmentId, projectId } = JSON.parse(key) as ScopedProjectRef;
  let previous: ReadonlyArray<EnvironmentThreadShell> = [];
  return Atom.make((get) => {
    const next = get(environmentThreadShells.navigationThreadShellsAtom).filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.projectId === projectId &&
        thread.deletedAt === null,
    );
    if (!arrayElementsEqual(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.withLabel("web-sakuban-project-threads"));
});

/** One checkout's listed threads, so work in other projects does not re-render its board. */
export const sakubanProjectThreadsAtom = ({ environmentId, projectId }: ScopedProjectRef) =>
  projectThreadsAtoms(JSON.stringify({ environmentId, projectId }));

type ProposalThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "projectId" | "id" | "worktreePath" | "branch" | "latestRun"
>;

const proposalRevision = (thread: ProposalThread) =>
  JSON.stringify([thread.worktreePath, thread.branch, thread.latestRun?.completedAt ?? null]);

/** A thread's spec edits, read again when a run of it ends. */
export const threadSpecProposalsAtom = (thread: ProposalThread) =>
  revisionedQuery(
    sakubanEnvironment.threadProposalsQuery({
      environmentId: thread.environmentId,
      input: { projectId: thread.projectId, threadId: thread.id },
    }),
    proposalRevision(thread),
  );

export interface ThreadSpecEdits {
  readonly threadId: ThreadId;
  readonly files: ReadonlyArray<SakubanProposalFile>;
}

const specEditsAtoms = Atom.family((key: string) => {
  const threads = JSON.parse(key) as ReadonlyArray<ProposalThread>;
  return Atom.make((get): ReadonlyArray<ThreadSpecEdits> =>
    threads.map((thread) => ({
      threadId: thread.id,
      files: AsyncResult.getOrElse(get(threadSpecProposalsAtom(thread)), () => null)?.files ?? [],
    })),
  ).pipe(Atom.withLabel("web-sakuban-spec-edits"));
});

/** The spec edits of several threads. One without a checkout yet has none, so it is not asked. */
export const specEditsAtom = (threads: ReadonlyArray<ProposalThread>) =>
  specEditsAtoms(
    JSON.stringify(
      threads
        .filter((thread) => thread.worktreePath !== null || thread.branch !== null)
        .map(({ environmentId, projectId, id, worktreePath, branch, latestRun }) => ({
          environmentId,
          projectId,
          id,
          worktreePath,
          branch,
          latestRun: latestRun === null ? null : { completedAt: latestRun.completedAt },
        })),
    ),
  );

type TelemetryThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "projectId" | "id" | "latestRun"
>;

const EMPTY_THREAD_TELEMETRY: ReadonlyMap<ThreadId, SakubanThreadRunTelemetry> = new Map();

const NO_THREAD_TELEMETRY_ATOM = Atom.make(EMPTY_THREAD_TELEMETRY).pipe(
  Atom.withLabel("web-sakuban-thread-telemetry:idle"),
);

const threadTelemetryAtoms = Atom.family((key: string) => {
  const { environmentId, projectId, threads } = JSON.parse(key) as {
    environmentId: EnvironmentId;
    projectId: ProjectId;
    threads: ReadonlyArray<readonly [ThreadId, string | null, string | null, string | null]>;
  };
  const threadIds = threads.map(([id]) => id);
  const queryAtom = revisionedQuery(
    sakubanEnvironment.threadTelemetryQuery({
      environmentId,
      input: { projectId, threadIds },
    }),
    key,
  );
  return Atom.make((get): ReadonlyMap<ThreadId, SakubanThreadRunTelemetry> => {
    const result = AsyncResult.getOrElse(get(queryAtom), () => null);
    if (!result || result.entries.length === 0) return EMPTY_THREAD_TELEMETRY;
    return new Map(result.entries.map((entry) => [entry.threadId, entry]));
  }).pipe(Atom.withLabel("web-sakuban-thread-telemetry"));
});

export const sakubanThreadTelemetryAtom = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threads: ReadonlyArray<TelemetryThread>,
) => {
  if (threads.length === 0) return NO_THREAD_TELEMETRY_ATOM;
  return threadTelemetryAtoms(
    JSON.stringify({
      environmentId,
      projectId,
      threads: threads
        .slice(0, 50)
        .map((thread) => [
          thread.id,
          thread.latestRun?.runId ?? null,
          thread.latestRun?.status ?? null,
          thread.latestRun?.completedAt ?? null,
        ]),
    }),
  );
};
