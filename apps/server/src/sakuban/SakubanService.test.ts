import * as NodeZlib from "node:zlib";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { ProjectId, RunAttemptId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { createPendingAttachmentId, planAttachmentClaim } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as SakubanService from "./SakubanService.ts";

const TEST_GIT_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "Test Author",
  GIT_AUTHOR_EMAIL: "test@local",
  GIT_COMMITTER_NAME: "Test Author",
  GIT_COMMITTER_EMAIL: "test@local",
};

const runGit = Effect.fn("SakubanService.test.runGit")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const out = yield* runner.run({
    command: "git",
    args,
    cwd,
    env: TEST_GIT_ENV,
    timeout: "30 seconds",
  });
  return out.stdout.trim();
});

const createTempGitRepo = Effect.fn("SakubanService.test.createTempGitRepo")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sakuban-test-" });
  yield* runGit(dir, ["init", "-b", "main"]);
  yield* fs.writeFileString(path.join(dir, "README.md"), "# Test Repo\n");
  yield* runGit(dir, ["add", "README.md"]);
  yield* runGit(dir, ["commit", "-m", "initial commit"]);
  return dir;
});

interface MockThreadRecords {
  readonly runs: ReadonlyArray<Partial<OrchestrationV2Run>>;
  readonly attempts: ReadonlyArray<Partial<OrchestrationV2RunAttempt>>;
  readonly providerTurns: ReadonlyArray<Partial<OrchestrationV2ProviderTurn>>;
  readonly messages: ReadonlyArray<Partial<OrchestrationV2ConversationMessage>>;
}

function makeSakubanLayer(
  projectId: ProjectId,
  workspaceRoot: string,
  thread: Partial<OrchestrationV2ThreadShell> | null = null,
  recordsByThreadId?: ReadonlyMap<ThreadId, MockThreadRecords>,
  threadsById?: ReadonlyMap<ThreadId, Partial<OrchestrationV2ThreadShell>>,
) {
  const project = {
    id: projectId,
    title: "Test Project",
    workspaceRoot,
  } as Project;

  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
  } as unknown as ProjectService.ProjectService["Service"]);

  const threadLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed((threadsById?.get(threadId) ?? thread) as OrchestrationV2ThreadShell | null),
    getThreadRecords: (
      threadId: ThreadId,
      _sections?: ReadonlyArray<string>,
      filter?: {
        readonly runIds?: ReadonlyArray<RunId>;
        readonly providerTurnAttemptIds?: ReadonlyArray<RunAttemptId>;
        readonly messageRoles?: ReadonlyArray<string>;
        readonly messageRunIds?: ReadonlyArray<RunId>;
        readonly recentMessageLimit?: number;
      },
    ) => {
      const records = recordsByThreadId?.get(threadId) ?? {
        runs: [],
        attempts: [],
        providerTurns: [],
        messages: [],
      };
      const runIdSet = filter?.runIds ? new Set(filter.runIds) : null;
      const attemptIdSet = filter?.providerTurnAttemptIds
        ? new Set(filter.providerTurnAttemptIds)
        : null;
      const roleSet = filter?.messageRoles ? new Set(filter.messageRoles) : null;
      const messageRunIdSet = filter?.messageRunIds ? new Set(filter.messageRunIds) : null;

      const runs = runIdSet
        ? records.runs.filter((run) => run.id !== undefined && runIdSet.has(run.id))
        : records.runs;
      const attempts = runIdSet
        ? records.attempts.filter(
            (attempt) => attempt.runId !== undefined && runIdSet.has(attempt.runId),
          )
        : records.attempts;
      const providerTurns = attemptIdSet
        ? records.providerTurns.filter(
            (turn) =>
              turn.runAttemptId !== undefined &&
              turn.runAttemptId !== null &&
              attemptIdSet.has(turn.runAttemptId),
          )
        : records.providerTurns;
      let messages = records.messages.filter((message) => {
        if (roleSet && (message.role === undefined || !roleSet.has(message.role))) return false;
        if (
          messageRunIdSet &&
          (message.runId === undefined ||
            message.runId === null ||
            !messageRunIdSet.has(message.runId))
        ) {
          return false;
        }
        return true;
      });
      if (filter?.recentMessageLimit !== undefined) {
        messages = messages.slice(-filter.recentMessageLimit);
      }

      return Effect.succeed({ runs, attempts, providerTurns, messages });
    },
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  return SakubanService.layer.pipe(Layer.provide(projectLayer), Layer.provide(threadLayer));
}

const pngChunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.byteLength);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(NodeZlib.crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** A PNG shaped like Excalidraw's export: the scene is deflated into a byte string in `tEXt`. */
const excalidrawPng = (label: string, width = 640) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(480, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const scene = JSON.stringify({
    type: "excalidraw",
    elements: [
      { id: "a", type: "rectangle" },
      { id: "b", type: "rectangle" },
      { id: "ta", type: "text", text: label, containerId: "a" },
      { id: "tb", type: "text", text: "Café", containerId: "b" },
      {
        id: "edge",
        type: "arrow",
        startBinding: { elementId: "a" },
        endBinding: { elementId: "b" },
      },
    ],
  });
  const envelope = JSON.stringify({
    version: "1",
    encoding: "bstring",
    compressed: true,
    encoded: NodeZlib.deflateSync(scene).toString("latin1"),
  });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("tEXt", Buffer.from(`application/vnd.excalidraw+json\0${envelope}`, "latin1")),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

const MACHINE = JSON.stringify({
  id: "checkout",
  initial: "idle",
  states: { idle: { on: { PAY: "paid" } }, paid: { type: "final" } },
});

let randomDraws = 0;
const BaseTestLayer = Layer.mergeAll(
  ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((size) => new Uint8Array(size).fill(++randomDraws)),
  ),
);

describe("SakubanService", () => {
  it.effect("returns empty files array when spec/ does not exist", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-empty");
      const snapshot = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getWorkspace({ projectId })),
        Effect.provide(makeSakubanLayer(projectId, repo)),
      );
      expect(snapshot.specDir).toBe("spec");
      expect(snapshot.hasGit).toBe(true);
      expect(snapshot.git?.branch).toBe("main");
      expect(snapshot.files).toEqual([]);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("supports writeChapter create, optimistic update, and conflict on stale baseHash", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-write");
      const result = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const created = yield* sakuban.writeChapter({
          projectId,
          path: "01-intro.md",
          content: "# Intro\n\nHello world.\n",
          baseHash: null,
        });
        if (created.status !== "ok") return yield* Effect.die("expected ok");

        const updated = yield* sakuban.writeChapter({
          projectId,
          path: "01-intro.md",
          content: "# Intro\n\nUpdated body.\n",
          baseHash: created.file.hash,
        });
        if (updated.status !== "ok") return yield* Effect.die("expected ok");

        const conflict = yield* sakuban.writeChapter({
          projectId,
          path: "01-intro.md",
          content: "# Intro\n\nStale write.\n",
          baseHash: created.file.hash,
        });
        return { created, updated, conflict };
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      expect(result.created.status).toBe("ok");
      expect(result.updated.status).toBe("ok");
      expect(result.conflict.status).toBe("conflict");
      if (result.conflict.status === "conflict") {
        expect(result.conflict.current?.hash).toBe(result.updated.file.hash);
      }
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("refuses path traversal and hidden chapter paths", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-traversal");
      const exits = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const traversal = yield* Effect.exit(
          sakuban.writeChapter({
            projectId,
            path: "../evil.md",
            content: "# Evil\n",
            baseHash: null,
          }),
        );
        const hidden = yield* Effect.exit(
          sakuban.writeChapter({
            projectId,
            path: ".hidden.md",
            content: "# Hidden\n",
            baseHash: null,
          }),
        );
        return { traversal, hidden };
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      expect(Exit.isFailure(exits.traversal)).toBe(true);
      expect(Exit.isFailure(exits.hidden)).toBe(true);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("renameChapter rewrites wikilinks across sibling chapters", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-rename");
      const renamed = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        yield* sakuban.writeChapter({
          projectId,
          path: "01-auth.md",
          content: "# Auth\n\n## Login\n\nDetails.\n",
          baseHash: null,
        });
        yield* sakuban.writeChapter({
          projectId,
          path: "02-api.md",
          content: "# API\n\nSee [[01-auth#login]] for auth details.\n",
          baseHash: null,
        });
        return yield* sakuban.renameChapter({
          projectId,
          fromPath: "01-auth.md",
          toPath: "01-identity.md",
        });
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      expect(renamed.rewrittenPaths).toEqual(["02-api.md"]);
      const apiFile = renamed.files.find((f) => f.path === "02-api.md");
      expect(apiFile?.content).toContain("[[01-identity#login]]");
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect(
    "prepareLaunch creates a hidden snapshot commit for dirty spec without touching real git status",
    () =>
      Effect.gen(function* () {
        const repo = yield* createTempGitRepo();
        const projectId = ProjectId.make("proj-launch");
        const launch = yield* Effect.gen(function* () {
          const sakuban = yield* SakubanService.SakubanService;
          yield* sakuban.writeChapter({
            projectId,
            path: "01-core.md",
            content: "# Core\n\n## Engine\n\nBuild the engine.\n",
            baseHash: null,
          });
          return yield* sakuban.prepareLaunch({
            projectId,
            sectionRef: "01-core#engine",
            scope: "slice",
          });
        }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

        expect(launch.snapshotRef).toMatch(/^refs\/t3\/sakuban-snapshots\//);
        expect(launch.baseRef).toBe(launch.snapshotRef);
        expect(launch.baseCommit).toBeTruthy();

        const snapshotContent = yield* runGit(repo, [
          "show",
          `${launch.baseCommit}:spec/01-core.md`,
        ]);
        expect(snapshotContent).toContain("Build the engine.");

        const status = yield* runGit(repo, ["status", "--porcelain", "-uall"]);
        expect(status).toContain("?? spec/01-core.md");
      }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("checkpoint commits only spec/ files", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-checkpoint");
      yield* fs.writeFileString(path.join(repo, "untracked-code.ts"), "export const x = 1;\n");

      const checkpointed = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        yield* sakuban.writeChapter({
          projectId,
          path: "01-plan.md",
          content: "# Plan\n\nCheckpoint me.\n",
          baseHash: null,
        });
        return yield* sakuban.checkpoint({
          projectId,
          message: "spec: add plan",
        });
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      expect(checkpointed.subject).toBe("spec: add plan");
      const committedFiles = yield* runGit(repo, [
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        checkpointed.sha,
      ]);
      expect(committedFiles).toBe("spec/01-plan.md");

      const status = yield* runGit(repo, ["status", "--porcelain"]);
      expect(status).toContain("?? untracked-code.ts");
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("getThreadProposals reports no edits while a thread has no checkout to read", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-proposals-no-checkout");
      const threadId = ThreadId.make("thread-no-checkout");

      const baseCommit = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        yield* sakuban.writeChapter({
          projectId,
          path: "01-core.md",
          content: '# Core\n\n## Engine <!-- section:id="engine" -->\n\nKeep me.\n',
          baseHash: null,
        });
        const launch = yield* sakuban.prepareLaunch({
          projectId,
          sectionRef: "01-core#engine",
          scope: "slice",
        });
        return launch.baseCommit;
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      const baseThread: Partial<OrchestrationV2ThreadShell> = {
        id: threadId,
        projectId,
        worktreePath: null,
        specOrigin: {
          sectionRef: "01-core#engine",
          scope: "slice",
          revision: "rev-1",
          baseCommit: baseCommit ?? undefined,
        },
      };

      const withNullBranch = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getThreadProposals({ projectId, threadId })),
        Effect.provide(makeSakubanLayer(projectId, repo, { ...baseThread, branch: null })),
      );
      expect(withNullBranch.files).toEqual([]);

      const withMissingBranch = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getThreadProposals({ projectId, threadId })),
        Effect.provide(
          makeSakubanLayer(projectId, repo, { ...baseThread, branch: "not-created-yet" }),
        ),
      );
      expect(withMissingBranch.files).toEqual([]);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect(
    "getThreadTelemetry aggregates latest-run usage, avoids leaking prior runs, and bounds preview",
    () =>
      Effect.gen(function* () {
        const repo = yield* createTempGitRepo();
        const projectId = ProjectId.make("proj-telemetry");
        const threadMulti = ThreadId.make("thread-multi");
        const threadNewRun = ThreadId.make("thread-new-run");
        const threadUnavailable = ThreadId.make("thread-unavailable");

        const run1 = RunId.make("run-1");
        const run2 = RunId.make("run-2");
        const run3 = RunId.make("run-3");
        const attempt1a = RunAttemptId.make("attempt-1a");
        const attempt1b = RunAttemptId.make("attempt-1b");
        const attemptOld = RunAttemptId.make("attempt-old");
        const attempt3 = RunAttemptId.make("attempt-3");
        const startedAt = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
        const completedAt = DateTime.makeUnsafe("2026-01-01T10:05:00.000Z");
        const longText = "A".repeat(450);

        const threadsById = new Map<ThreadId, Partial<OrchestrationV2ThreadShell>>([
          [threadMulti, { id: threadMulti, projectId, latestRunId: run1 }],
          [threadNewRun, { id: threadNewRun, projectId, latestRunId: run2 }],
          [threadUnavailable, { id: threadUnavailable, projectId, latestRunId: run3 }],
        ]);

        const recordsByThreadId = new Map<ThreadId, MockThreadRecords>([
          [
            threadMulti,
            {
              runs: [{ id: run1, startedAt, completedAt }],
              attempts: [
                { id: attempt1a, runId: run1 },
                { id: attempt1b, runId: run1 },
              ],
              providerTurns: [
                {
                  runAttemptId: attempt1a,
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    hasSubagents: false,
                    usageStatus: "complete",
                    inputTokens: 1200,
                    outputTokens: 300,
                    cachedInputTokens: 400,
                  },
                },
                {
                  runAttemptId: attempt1b,
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    hasSubagents: false,
                    usageStatus: "partial",
                    inputTokens: 800,
                    outputTokens: 200,
                    reasoningTokens: 150,
                  },
                },
              ],
              messages: [
                { role: "user", runId: run1, text: "Do the thing" },
                { role: "assistant", runId: run1, text: longText },
              ],
            },
          ],
          [
            threadNewRun,
            {
              runs: [{ id: run2, startedAt, completedAt: null }],
              attempts: [{ id: attemptOld, runId: run1 }],
              providerTurns: [
                {
                  runAttemptId: attemptOld,
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    hasSubagents: false,
                    usageStatus: "complete",
                    inputTokens: 9999,
                    outputTokens: 8888,
                  },
                },
              ],
              messages: [{ role: "assistant", runId: run1, text: "Old run reply" }],
            },
          ],
          [
            threadUnavailable,
            {
              runs: [{ id: run3, startedAt, completedAt }],
              attempts: [{ id: attempt3, runId: run3 }],
              providerTurns: [
                {
                  runAttemptId: attempt3,
                  turnTokenUsage: {
                    usageScope: "main_agent",
                    hasSubagents: false,
                    usageStatus: "unavailable",
                  },
                },
              ],
              messages: [{ role: "assistant", runId: run3, text: "Done." }],
            },
          ],
        ]);

        const result = yield* SakubanService.SakubanService.pipe(
          Effect.flatMap((sakuban) =>
            sakuban.getThreadTelemetry({
              projectId,
              threadIds: [threadMulti, threadNewRun, threadUnavailable],
            }),
          ),
          Effect.provide(makeSakubanLayer(projectId, repo, null, recordsByThreadId, threadsById)),
        );

        expect(result.entries).toHaveLength(3);

        const multi = result.entries.find((e) => e.threadId === threadMulti)!;
        expect(multi.runId).toBe(run1);
        expect(multi.usageStatus).toBe("partial");
        expect(multi.inputTokens).toBe(2000);
        expect(multi.outputTokens).toBe(500);
        expect(multi.cachedInputTokens).toBe(400);
        expect(multi.reasoningTokens).toBe(150);
        expect(multi.latestAssistantPreview).toHaveLength(400);
        expect(multi.latestAssistantPreview?.endsWith("…")).toBe(true);

        const fresh = result.entries.find((e) => e.threadId === threadNewRun)!;
        expect(fresh.runId).toBe(run2);
        expect(fresh.usageStatus).toBeNull();
        expect(fresh.inputTokens).toBeNull();
        expect(fresh.outputTokens).toBeNull();
        expect(fresh.latestAssistantPreview).toBeNull();

        const unavail = result.entries.find((e) => e.threadId === threadUnavailable)!;
        expect(unavail.usageStatus).toBe("unavailable");
        expect(unavail.inputTokens).toBeNull();
        expect(unavail.outputTokens).toBeNull();
        expect(unavail.latestAssistantPreview).toBe("Done.");
      }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("getThreadSpecDiff diffs target and parent changes against git baseline", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-spec-diff-git");
      const threadId = ThreadId.make("thread-spec-diff-git");

      const launch = yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const created = yield* sakuban.writeChapter({
          projectId,
          path: "01-core.md",
          content: [
            '# Core <!-- section:id="core" -->',
            "Original parent.",
            "",
            '## Engine <!-- section:id="engine" -->',
            "Original target.",
          ].join("\n"),
          baseHash: null,
        });
        if (created.status !== "ok") return yield* Effect.die("expected ok");
        const prepared = yield* sakuban.prepareLaunch({
          projectId,
          sectionRef: "01-core#engine",
          scope: "slice",
        });
        yield* sakuban.writeChapter({
          projectId,
          path: "01-core.md",
          content: [
            '# Core <!-- section:id="core" -->',
            "Updated parent.",
            "",
            '## Engine <!-- section:id="engine" -->',
            "Updated target.",
          ].join("\n"),
          baseHash: created.file.hash,
        });
        return prepared;
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

      const thread: Partial<OrchestrationV2ThreadShell> = {
        id: threadId,
        projectId,
        specOrigin: {
          sectionRef: "01-core#engine",
          scope: "slice",
          revision: launch.revision,
          baseCommit: launch.baseCommit ?? undefined,
        },
      };

      const diff = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getThreadSpecDiff({ projectId, threadId })),
        Effect.provide(makeSakubanLayer(projectId, repo, thread)),
      );

      expect(diff.baselineAvailable).toBe(true);
      expect(diff.targetMissing).toBe(false);
      expect(diff.sectionRef).toBe("01-core#engine");
      expect(diff.changes.map((c) => `${c.role}:${c.kind}`)).toEqual([
        "target:modified",
        "lineage:modified",
      ]);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect(
    "getThreadSpecDiff falls back to stored launch prompt for parent-only edits and rejects mismatched revisions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sakuban-nogit-" });
        const projectId = ProjectId.make("proj-spec-diff-fallback");
        const threadMatch = ThreadId.make("thread-spec-diff-match");
        const threadMismatch = ThreadId.make("thread-spec-diff-mismatch");

        const launch = yield* Effect.gen(function* () {
          const sakuban = yield* SakubanService.SakubanService;
          const created = yield* sakuban.writeChapter({
            projectId,
            path: "01-core.md",
            content: [
              '# Core <!-- section:id="core" -->',
              "Original parent.",
              "",
              '## Engine <!-- section:id="engine" -->',
              "Unchanged target.",
            ].join("\n"),
            baseHash: null,
          });
          if (created.status !== "ok") return yield* Effect.die("expected ok");
          const prepared = yield* sakuban.prepareLaunch({
            projectId,
            sectionRef: "01-core#engine",
            scope: "slice",
          });
          yield* sakuban.writeChapter({
            projectId,
            path: "01-core.md",
            content: [
              '# Core <!-- section:id="core" -->',
              "Edited parent only.",
              "",
              '## Engine <!-- section:id="engine" -->',
              "Unchanged target.",
            ].join("\n"),
            baseHash: created.file.hash,
          });
          return prepared;
        }).pipe(Effect.provide(makeSakubanLayer(projectId, dir)));

        const createdAt = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
        const threadsById = new Map<ThreadId, Partial<OrchestrationV2ThreadShell>>([
          [
            threadMatch,
            {
              id: threadMatch,
              projectId,
              specOrigin: {
                sectionRef: "01-core#engine",
                scope: "slice",
                revision: launch.revision,
              },
            },
          ],
          [
            threadMismatch,
            {
              id: threadMismatch,
              projectId,
              specOrigin: {
                sectionRef: "01-core#engine",
                scope: "slice",
                revision: "stale-revision-id",
              },
            },
          ],
        ]);
        const recordsByThreadId = new Map<ThreadId, MockThreadRecords>([
          [
            threadMatch,
            {
              runs: [],
              attempts: [],
              providerTurns: [],
              messages: [{ role: "user", text: launch.promptText, createdAt }],
            },
          ],
          [
            threadMismatch,
            {
              runs: [],
              attempts: [],
              providerTurns: [],
              messages: [{ role: "user", text: launch.promptText, createdAt }],
            },
          ],
        ]);

        const layer = makeSakubanLayer(projectId, dir, null, recordsByThreadId, threadsById);
        const [matched, mismatched] = yield* Effect.all([
          SakubanService.SakubanService.pipe(
            Effect.flatMap((s) => s.getThreadSpecDiff({ projectId, threadId: threadMatch })),
          ),
          SakubanService.SakubanService.pipe(
            Effect.flatMap((s) => s.getThreadSpecDiff({ projectId, threadId: threadMismatch })),
          ),
        ]).pipe(Effect.provide(layer));

        expect(matched.baselineAvailable).toBe(true);
        expect(matched.targetMissing).toBe(false);
        expect(matched.changes.map((c) => `${c.role}:${c.kind}`)).toEqual(["lineage:modified"]);

        expect(mismatched.baselineAvailable).toBe(false);
        expect(mismatched.targetMissing).toBe(false);
        expect(mismatched.changes).toEqual([]);
      }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect(
    "getThreadSpecDiff resolves a moved section with explicit marker ID without reporting removed",
    () =>
      Effect.gen(function* () {
        const repo = yield* createTempGitRepo();
        const projectId = ProjectId.make("proj-spec-diff-moved");
        const threadId = ThreadId.make("thread-spec-diff-moved");

        const launch = yield* Effect.gen(function* () {
          const sakuban = yield* SakubanService.SakubanService;
          yield* sakuban.writeChapter({
            projectId,
            path: "01-auth.md",
            content: [
              '# Auth <!-- section:id="auth" -->',
              "Auth parent.",
              "",
              '## Login <!-- section:id="login-id" -->',
              "Login body.",
            ].join("\n"),
            baseHash: null,
          });
          const prepared = yield* sakuban.prepareLaunch({
            projectId,
            sectionRef: "01-auth#login-id",
            scope: "slice",
          });
          yield* sakuban.renameChapter({
            projectId,
            fromPath: "01-auth.md",
            toPath: "01-identity.md",
          });
          return prepared;
        }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

        const thread: Partial<OrchestrationV2ThreadShell> = {
          id: threadId,
          projectId,
          specOrigin: {
            sectionRef: "01-auth#login-id",
            scope: "slice",
            revision: launch.revision,
            baseCommit: launch.baseCommit ?? undefined,
          },
        };

        const diff = yield* SakubanService.SakubanService.pipe(
          Effect.flatMap((sakuban) => sakuban.getThreadSpecDiff({ projectId, threadId })),
          Effect.provide(makeSakubanLayer(projectId, repo, thread)),
        );

        expect(diff.baselineAvailable).toBe(true);
        expect(diff.targetMissing).toBe(false);
        expect(diff.sectionRef).toBe("01-identity#login-id");
        expect(diff.changes).toEqual([]);
      }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("writeDiagram stores an Excalidraw PNG, describes its scene, and guards writes", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-diagram");
      const diagram = { projectId, path: "diagrams/checkout.excalidraw.png" };
      yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const first = excalidrawPng("Cart");
        const created = yield* sakuban.writeDiagram({
          ...diagram,
          pngBase64: first.toString("base64"),
          baseHash: null,
        });
        if (created.status !== "ok") return yield* Effect.die("expected ok");
        expect(created.artifact).toMatchObject({
          kind: "diagram",
          width: 640,
          height: 480,
          sizeBytes: first.byteLength,
        });
        expect(created.artifact.summaryText).toContain(
          "Source: spec/diagrams/checkout.excalidraw.png",
        );
        expect(created.artifact.summaryText).toContain("- Cart -> Café");
        expect(created.artifact.contextHash).not.toBe(created.artifact.hash);
        expect(Buffer.from(yield* fs.readFile(path.join(repo, "spec", diagram.path)))).toEqual(
          first,
        );

        const snapshot = yield* sakuban.getWorkspace({ projectId });
        expect(snapshot.artifacts).toEqual([created.artifact]);
        expect(snapshot.git?.dirtySpecFiles).toEqual([diagram.path]);

        const stale = yield* sakuban.writeDiagram({
          ...diagram,
          pngBase64: excalidrawPng("Basket").toString("base64"),
          baseHash: null,
        });
        expect(stale).toEqual({ status: "conflict", current: created.artifact });

        const notPng = yield* Effect.flip(
          sakuban.writeDiagram({
            ...diagram,
            pngBase64: Buffer.from("<svg/>").toString("base64"),
            baseHash: created.artifact.hash,
          }),
        );
        expect(notPng.code).toBe("invalid_diagram");

        yield* fs.symlink(path.join(repo, "spec", "diagrams"), path.join(repo, "spec", "linked"));
        for (const badPath of ["../out.png", ".hidden/a.png", "a.svg", "linked/a.png"]) {
          const refused = yield* Effect.flip(
            sakuban.writeDiagram({
              projectId,
              path: badPath,
              pngBase64: first.toString("base64"),
              baseHash: null,
            }),
          );
          expect(refused.code).toBe("invalid_path");
        }
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("writeDiagram takes one pending upload and removes it once saved or refused", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-diagram-upload");
      const diagram = { projectId, path: "diagrams/checkout.excalidraw.png", baseHash: null };
      const png = excalidrawPng("Cart");
      yield* Effect.gen(function* () {
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        yield* fs.makeDirectory(attachmentsDir, { recursive: true });
        const stage = Effect.fnUntraced(function* (id: string, bytes: Uint8Array) {
          const file = path.join(attachmentsDir, `${id}.png`);
          yield* fs.writeFile(file, bytes);
          return { file, uploadAttachmentId: ChatAttachmentId.make(id) };
        });
        yield* Effect.gen(function* () {
          const sakuban = yield* SakubanService.SakubanService;
          const { uploadAttachmentId, file } = yield* stage(createPendingAttachmentId(), png);

          for (const source of [{}, { uploadAttachmentId, pngBase64: png.toString("base64") }]) {
            const refused = yield* Effect.flip(sakuban.writeDiagram({ ...diagram, ...source }));
            expect(refused.code).toBe("invalid_diagram");
          }
          const conflict = yield* sakuban.writeDiagram({
            ...diagram,
            uploadAttachmentId,
            baseHash: "stale",
          });
          expect(conflict.status).toBe("conflict");
          expect(yield* fs.exists(file)).toBe(true);

          const saved = yield* sakuban.writeDiagram({ ...diagram, uploadAttachmentId });
          expect(saved.status).toBe("ok");
          expect(Buffer.from(yield* fs.readFile(path.join(repo, "spec", diagram.path)))).toEqual(
            png,
          );
          expect(yield* fs.exists(file)).toBe(false);

          const owned = yield* stage(
            createPendingAttachmentId().replace("pending", "thread-other"),
            png,
          );
          const foreign = yield* Effect.flip(
            sakuban.writeDiagram({
              ...diagram,
              path: "diagrams/foreign.png",
              uploadAttachmentId: owned.uploadAttachmentId,
            }),
          );
          expect(foreign.code).toBe("attachment_not_found");
          expect(yield* fs.exists(owned.file)).toBe(true);

          for (const bytes of [Buffer.from("<svg/>"), Buffer.alloc(10 * 1024 * 1024 + 1)]) {
            const bad = yield* stage(createPendingAttachmentId(), bytes);
            const refused = yield* Effect.flip(
              sakuban.writeDiagram({ ...diagram, uploadAttachmentId: bad.uploadAttachmentId }),
            );
            expect(refused.code).toBe("invalid_diagram");
            expect(yield* fs.exists(bad.file)).toBe(false);
          }
        }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));
      }).pipe(Effect.provide(ServerConfig.layerTest(repo, { prefix: "t3-sakuban-config-" })));
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("a same-size diagram write with an unchanged mtime is not served from the cache", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-diagram-cache");
      const diagram = { projectId, path: "diagrams/a.png" };
      const file = path.join(repo, "spec", diagram.path);
      const mtime = 1_700_000_000;
      const sameSize = (label: string) => Buffer.concat([excalidrawPng(label)], 1024);
      const [first, second] = [sameSize("Cart"), sameSize("Basket")];
      yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const created = yield* sakuban.writeDiagram({
          ...diagram,
          pngBase64: first.toString("base64"),
          baseHash: null,
        });
        if (created.status !== "ok") return yield* Effect.die("expected ok");
        yield* fs.utimes(file, mtime, mtime);
        yield* sakuban.getWorkspace({ projectId });

        const updated = yield* sakuban.writeDiagram({
          ...diagram,
          pngBase64: second.toString("base64"),
          baseHash: created.artifact.hash,
        });
        if (updated.status !== "ok") return yield* Effect.die("expected ok");
        yield* fs.utimes(file, mtime, mtime);
        const { artifacts } = yield* sakuban.getWorkspace({ projectId });
        expect(artifacts).toMatchObject([{ path: diagram.path, hash: updated.artifact.hash }]);
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("a spec directory symlinked outside the workspace is not indexed", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sakuban-outside-" });
      const projectId = ProjectId.make("proj-external-spec");
      yield* fs.writeFileString(path.join(outside, "secret.md"), "# Secret\n");
      yield* fs.writeFile(path.join(outside, "secret.png"), excalidrawPng("Secret"));
      yield* fs.symlink(outside, path.join(repo, "spec"));
      const snapshot = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getWorkspace({ projectId })),
        Effect.provide(makeSakubanLayer(projectId, repo)),
      );
      expect(snapshot).toMatchObject({ files: [], artifacts: [] });
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("an oversized statechart is skipped, never overwritten, and never looks deleted", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-oversized");
      const threadId = ThreadId.make("thread-oversized");
      const spec = path.join(repo, "spec");
      const chart = path.join(spec, "big.machine.json");
      yield* fs.makeDirectory(spec);
      yield* fs.writeFileString(chart, MACHINE);
      yield* fs.writeFileString(path.join(spec, "ok.machine.json"), MACHINE);
      yield* fs.writeFileString(path.join(spec, "01-core.md"), "# Core\n");
      yield* runGit(repo, ["add", "-A"]);
      yield* runGit(repo, ["commit", "-m", "spec"]);
      const baseCommit = yield* runGit(repo, ["rev-parse", "HEAD"]);
      yield* fs.writeFileString(chart, MACHINE + " ".repeat(1024 * 1024));

      yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const { artifacts } = yield* sakuban.getWorkspace({ projectId });
        expect(artifacts?.map((a) => a.path)).toEqual(["ok.machine.json"]);

        const refused = yield* Effect.flip(
          sakuban.writeStatechart({
            projectId,
            path: "big.machine.json",
            content: MACHINE,
            baseHash: null,
          }),
        );
        expect(refused.code).toBe("artifact_too_large");

        const launch = yield* sakuban.prepareLaunch({
          projectId,
          sectionRef: "01-core#core",
          scope: "slice",
        });
        const tree = yield* runGit(repo, ["ls-tree", "-r", "--name-only", launch.baseCommit!]);
        expect(tree.split("\n")).toContain("spec/big.machine.json");

        expect((yield* sakuban.getThreadProposals({ projectId, threadId })).files).toEqual([]);
      }).pipe(
        Effect.provide(
          makeSakubanLayer(projectId, repo, {
            id: threadId,
            projectId,
            worktreePath: repo,
            specOrigin: { sectionRef: "01-core#core", scope: "slice", revision: "r", baseCommit },
          }),
        ),
      );

      yield* runGit(repo, ["checkout", "-b", "oversized-branch"]);
      yield* runGit(repo, ["add", "spec/big.machine.json"]);
      yield* runGit(repo, ["commit", "-m", "oversized chart"]);
      yield* runGit(repo, ["checkout", "-"]);

      const branchProposals = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getThreadProposals({ projectId, threadId })),
        Effect.provide(
          makeSakubanLayer(projectId, repo, {
            id: threadId,
            projectId,
            worktreePath: null,
            branch: "oversized-branch",
            specOrigin: { sectionRef: "01-core#core", scope: "slice", revision: "r", baseCommit },
          }),
        ),
      );
      expect(branchProposals.files).toEqual([]);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("prepareLaunch leaves out PNGs over 2000px but keeps their text", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-large-png");
      const spec = path.join(repo, "spec");
      yield* fs.makeDirectory(spec);
      yield* fs.writeFileString(
        path.join(spec, "01-core.md"),
        "# Core\n\n[[diagram:fits]] [[diagram:wide]]\n",
      );
      yield* fs.writeFile(path.join(spec, "fits.png"), excalidrawPng("Fits", 2000));
      yield* fs.writeFile(path.join(spec, "wide.png"), excalidrawPng("Wide", 2001));
      const launch = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) =>
          sakuban.prepareLaunch({
            projectId,
            sectionRef: "01-core#core",
            scope: "slice",
            attachmentCopies: 20,
          }),
        ),
        Effect.provide(
          makeSakubanLayer(projectId, repo).pipe(
            Layer.provide(ServerConfig.layerTest(repo, { prefix: "t3-sakuban-config-" })),
          ),
        ),
      );
      expect(launch.attachmentSets).toHaveLength(20);
      expect(launch.attachmentSets?.[0]?.map((a) => a.name)).toEqual(["fits.png"]);
      expect(launch.promptText).toContain('<diagram path="spec/wide.png"');
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("statecharts round-trip, conflict on stale hashes, and reject unsafe JSON", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-statechart");
      const chart = { projectId, path: "statecharts/checkout.machine.json" };
      yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        expect((yield* Effect.flip(sakuban.readStatechart(chart))).code).toBe("not_found");

        const created = yield* sakuban.writeStatechart({
          ...chart,
          content: MACHINE,
          baseHash: null,
        });
        if (created.status !== "ok") return yield* Effect.die("expected ok");
        expect(yield* sakuban.readStatechart(chart)).toEqual({
          artifact: created.artifact,
          content: MACHINE,
        });

        const stale = yield* sakuban.writeStatechart({
          ...chart,
          content: MACHINE,
          baseHash: "stale",
        });
        expect(stale).toEqual({
          status: "conflict",
          current: created.artifact,
          currentContent: MACHINE,
        });

        for (const content of [
          "{ nope",
          '{"__proto__":{"polluted":true},"states":{}}',
          '{"initial":"a","states":{"a":{"on":{"GO":{"target":"a","guard":{"run":"x"}}}}}}',
        ]) {
          const rejected = yield* Effect.flip(
            sakuban.writeStatechart({ ...chart, content, baseHash: created.artifact.hash }),
          );
          expect(rejected.code).toBe("invalid_statechart");
        }

        expect(yield* sakuban.deleteArtifact({ ...chart, baseHash: "stale" })).toEqual({
          status: "conflict",
          current: created.artifact,
        });
        expect(
          yield* sakuban.deleteArtifact({ ...chart, baseHash: created.artifact.hash }),
        ).toEqual({ status: "ok" });

        // A file broken outside the editor must stay listed, so it can be opened and fixed.
        yield* fs.writeFileString(path.join(repo, "spec", chart.path), "{ nope");
        const { artifacts } = yield* sakuban.getWorkspace({ projectId });
        expect(artifacts).toMatchObject([{ path: chart.path, summaryText: "{ nope" }]);
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect(
    "a launch snapshots artifacts, stages one claimable PNG per copy, and keeps a diffable baseline",
    () =>
      Effect.gen(function* () {
        const repo = yield* createTempGitRepo();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const projectId = ProjectId.make("proj-launch-artifacts");
        const threadId = ThreadId.make("thread-launch-artifacts");
        const diagramPath = "diagrams/checkout.excalidraw.png";
        const chartPath = "statecharts/checkout.machine.json";
        const png = excalidrawPng("Cart");

        yield* fs.makeDirectory(path.join(repo, "spec"));
        yield* fs.writeFileString(path.join(repo, "spec", "old.machine.json"), MACHINE);
        yield* fs.writeFileString(path.join(repo, "spec", "notes.txt"), "keep\n");
        yield* fs.symlink("notes.txt", path.join(repo, "spec", "link.png"));
        yield* runGit(repo, ["add", "-A"]);
        yield* runGit(repo, ["commit", "-m", "spec"]);
        yield* fs.remove(path.join(repo, "spec", "old.machine.json"));
        yield* fs.remove(path.join(repo, "spec", "notes.txt"));

        yield* Effect.gen(function* () {
          const { attachmentsDir } = yield* ServerConfig.ServerConfig;
          const launch = yield* Effect.gen(function* () {
            const sakuban = yield* SakubanService.SakubanService;
            yield* sakuban.writeChapter({
              projectId,
              path: "01-core.md",
              content: "# Core\n\n## Pay\n\n[[diagram:checkout]] and [[statechart:checkout]]\n",
              baseHash: null,
            });
            const diagram = yield* sakuban.writeDiagram({
              projectId,
              path: diagramPath,
              pngBase64: png.toString("base64"),
              baseHash: null,
            });
            yield* sakuban.writeStatechart({
              projectId,
              path: chartPath,
              content: MACHINE,
              baseHash: null,
            });
            const target = { projectId, sectionRef: "01-core#pay", scope: "slice" as const };
            const compiled = yield* sakuban.compileContext(target);
            expect(compiled.referencedStatechartPaths).toEqual([chartPath]);
            const prepared = yield* sakuban.prepareLaunch({
              ...target,
              expectedRevision: compiled.revision,
              attachmentCopies: 2,
            });
            expect(
              (yield* sakuban.prepareLaunch({ ...target, attachmentCopies: 0 })).attachmentSets,
            ).toEqual([]);
            if (diagram.status !== "ok") return yield* Effect.die("expected ok");
            yield* sakuban.writeDiagram({
              projectId,
              path: diagramPath,
              pngBase64: excalidrawPng("Basket").toString("base64"),
              baseHash: diagram.artifact.hash,
            });
            return prepared;
          }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));

          expect(launch.promptText).toContain("<diagram ");
          expect(launch.promptText).toContain("<statechart ");
          expect(launch.referencedDiagramPaths).toEqual([diagramPath]);

          const tree = yield* runGit(repo, ["ls-tree", "-r", "--name-only", launch.baseCommit!]);
          expect(tree.split("\n")).toEqual([
            "README.md",
            "spec/01-core.md",
            `spec/${diagramPath}`,
            "spec/link.png",
            "spec/notes.txt",
            `spec/${chartPath}`,
          ]);

          const attachments = (launch.attachmentSets ?? []).flat();
          expect(launch.attachmentSets).toHaveLength(2);
          expect(new Set(attachments.map((a) => a.id)).size).toBe(2);
          for (const attachment of attachments) {
            expect(attachment).toMatchObject({
              type: "image",
              name: "checkout.excalidraw.png",
              mimeType: "image/png",
              sizeBytes: png.byteLength,
            });
            const claim = planAttachmentClaim({
              attachmentsDir,
              threadId,
              attachmentId: attachment.id,
            });
            if (!claim.ok) return yield* Effect.die(claim.reason);
            expect(Buffer.from(yield* fs.readFile(claim.currentPath))).toEqual(png);
          }

          const diff = yield* SakubanService.SakubanService.pipe(
            Effect.flatMap((sakuban) => sakuban.getThreadSpecDiff({ projectId, threadId })),
            Effect.provide(
              makeSakubanLayer(projectId, repo, {
                id: threadId,
                projectId,
                specOrigin: {
                  sectionRef: launch.sectionRef,
                  scope: launch.scope,
                  revision: launch.revision,
                  baseCommit: launch.baseCommit,
                },
              }),
            ),
          );
          expect(diff.baselineAvailable).toBe(true);
          expect(diff.changes.map((c) => `${c.ref}:${c.kind}`)).toEqual([
            `diagram:${diagramPath}:modified`,
          ]);
        }).pipe(Effect.provide(ServerConfig.layerTest(repo, { prefix: "t3-sakuban-config-" })));
      }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("getThreadProposals includes statechart edits but never diagrams", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("proj-proposals-artifacts");
      const threadId = ThreadId.make("thread-proposals-artifacts");
      const spec = path.join(repo, "spec");
      yield* fs.makeDirectory(spec);
      yield* fs.writeFileString(path.join(spec, "a.machine.json"), MACHINE);
      yield* fs.writeFile(path.join(spec, "a.excalidraw.png"), excalidrawPng("Cart"));
      yield* runGit(repo, ["add", "-A"]);
      yield* runGit(repo, ["commit", "-m", "spec"]);
      const baseCommit = yield* runGit(repo, ["rev-parse", "HEAD"]);

      const worktree = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sakuban-worktree-" });
      const proposed = MACHINE.replace("PAY", "SETTLE");
      yield* fs.makeDirectory(path.join(worktree, "spec"));
      yield* fs.writeFileString(path.join(worktree, "spec", "a.machine.json"), proposed);
      yield* fs.writeFile(path.join(worktree, "spec", "a.excalidraw.png"), excalidrawPng("New"));

      const result = yield* SakubanService.SakubanService.pipe(
        Effect.flatMap((sakuban) => sakuban.getThreadProposals({ projectId, threadId })),
        Effect.provide(
          makeSakubanLayer(projectId, repo, {
            id: threadId,
            projectId,
            worktreePath: worktree,
            specOrigin: { sectionRef: "a#a", scope: "slice", revision: "r", baseCommit },
          }),
        ),
      );
      expect(result.files).toEqual([
        {
          path: "a.machine.json",
          baseContent: MACHINE,
          proposedContent: proposed,
          currentContent: MACHINE,
        },
      ]);
    }).pipe(Effect.provide(BaseTestLayer)),
  );

  it.effect("concurrent writes from the same base let one through and report the rest", () =>
    Effect.gen(function* () {
      const repo = yield* createTempGitRepo();
      const projectId = ProjectId.make("proj-concurrent");
      yield* Effect.gen(function* () {
        const sakuban = yield* SakubanService.SakubanService;
        const results = yield* Effect.forEach(
          ["one", "two", "three", "four"],
          (content) =>
            sakuban.writeChapter({ projectId, path: "new/01.md", content, baseHash: null }),
          { concurrency: "unbounded" },
        );
        const written = results.flatMap((r) => (r.status === "ok" ? [r.file] : []));
        expect(written).toHaveLength(1);
        for (const result of results) {
          if (result.status === "conflict") expect(result.current).toEqual(written[0]);
        }
        expect((yield* sakuban.getWorkspace({ projectId })).files).toEqual(written);
      }).pipe(Effect.provide(makeSakubanLayer(projectId, repo)));
    }).pipe(Effect.provide(BaseTestLayer)),
  );
});
