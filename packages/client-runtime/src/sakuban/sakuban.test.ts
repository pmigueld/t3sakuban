import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadSpecOrigin } from "@t3tools/contracts/sakuban";
import { buildWorkspace, compileContext, hashText } from "@t3tools/shared/sakuban";

import type { EnvironmentProject, EnvironmentThreadShell } from "../state/models.ts";
import type { ProjectGroupingSettings } from "../state/projectGrouping.ts";
import {
  createSpecEditSession,
  transitionSpecEditSession,
  SpecSaveController,
  type SpecSaveResult,
  findArtifactBacklinks,
  listSpecArtifactsByKind,
  buildProjectOverviewModel,
  canApplyRedoEntry,
  canApplyUndoEntry,
  commitSpecRedo,
  commitSpecUndo,
  declinedProposalId,
  EMPTY_UNDO_STACK,
  indexThreadsBySection,
  isSpecThreadDrifted,
  isSpecThreadSteered,
  isThreadMessagesSteered,
  MAX_SPEC_UNDO_ENTRIES,
  peekSpecRedo,
  peekSpecUndo,
  pushSpecUndo,
  rankSearchSections,
  resolveProjectCheckouts,
  splitProposals,
  type SpecUndoEntry,
} from "./index.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJECT_A = ProjectId.make("proj-a");
const PROJECT_B = ProjectId.make("proj-b");

const DEFAULT_GROUPING: ProjectGroupingSettings = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
};

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    id: PROJECT_A,
    environmentId: ENV_LOCAL,
    title: "t3code",
    hasCustomTitle: false,
    workspaceRoot: "/Users/dev/t3code",
    repositoryIdentity: {
      canonicalKey: "github.com/t3tools/t3code",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/t3tools/t3code",
      },
      displayName: "t3tools/t3code",
      provider: "github",
      owner: "t3tools",
      name: "t3code",
      rootPath: "/Users/dev/t3code",
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    pinnedAt: null,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  } as EnvironmentProject;
}

function makeThread(
  overrides: Partial<EnvironmentThreadShell> & { specOrigin?: ThreadSpecOrigin } = {},
): EnvironmentThreadShell {
  const { specOrigin, ...rest } = overrides;
  return {
    environmentId: ENV_LOCAL,
    id: ThreadId.make("thread-1"),
    projectId: PROJECT_A,
    title: "Implement auth",
    providerInstanceId: "codex" as ProviderInstanceId,
    modelSelection: { instanceId: "codex" as ProviderInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    hasActionableProposedPlan: false,
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:05:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {
      specOrigin,
      pendingRuntimeRequest: null,
    } as EnvironmentThreadShell["source"],
    ...rest,
  };
}

function makeSampleWorkspace(body = "Implement login flow.") {
  const content = [
    "# Auth",
    "",
    '## Login <!-- section:id="login" status="in-progress" -->',
    "",
    body,
    "",
    '## Logout <!-- section:id="logout" status="done" -->',
    "",
    "Clear session cookie.",
    "",
  ].join("\n");
  return buildWorkspace([
    {
      path: "01-auth.md",
      content,
      hash: hashText(content),
      mtimeMs: 1,
    },
  ]);
}

describe("resolveProjectCheckouts", () => {
  it("resolves a single checkout without ambiguity", () => {
    const project = makeProject();
    const resolved = resolveProjectCheckouts({
      projectKey: "github.com/t3tools/t3code",
      projects: [project],
      groupingSettings: DEFAULT_GROUPING,
      preferredEnvironmentId: ENV_LOCAL,
      environmentLabelById: new Map([[ENV_LOCAL, "MacBook"]]),
    });

    expect(resolved.active).toBe(project);
    expect(resolved.candidates).toHaveLength(1);
    expect(resolved.candidates[0]?.environmentLabel).toBe("MacBook");
    expect(resolved.isAmbiguous).toBe(false);
  });

  it("marks multi-checkout repository groups ambiguous until explicitly disambiguated", () => {
    const local = makeProject({ id: PROJECT_A, environmentId: ENV_LOCAL });
    const remote = makeProject({
      id: PROJECT_B,
      environmentId: ENV_REMOTE,
      workspaceRoot: "/srv/t3code",
      repositoryIdentity: {
        ...local.repositoryIdentity!,
        rootPath: "/srv/t3code",
      },
    });

    const ambiguous = resolveProjectCheckouts({
      projectKey: "github.com/t3tools/t3code",
      projects: [local, remote],
      groupingSettings: DEFAULT_GROUPING,
      preferredEnvironmentId: ENV_REMOTE,
      environmentLabelById: new Map([
        [ENV_LOCAL, "MacBook"],
        [ENV_REMOTE, "Linux Box"],
      ]),
    });

    expect(ambiguous.candidates).toHaveLength(2);
    expect(ambiguous.active).toBe(remote);
    expect(ambiguous.isAmbiguous).toBe(true);

    const disambiguated = resolveProjectCheckouts({
      projectKey: "github.com/t3tools/t3code",
      projects: [local, remote],
      groupingSettings: DEFAULT_GROUPING,
      preferredEnvironmentId: ENV_REMOTE,
      requestedEnvironmentId: ENV_LOCAL,
      requestedProjectId: PROJECT_A,
    });

    expect(disambiguated.active).toBe(local);
    expect(disambiguated.isAmbiguous).toBe(false);
  });

  it("falls back to direct project id / physical key lookup", () => {
    const project = makeProject({ repositoryIdentity: null });
    const resolved = resolveProjectCheckouts({
      projectKey: `${ENV_LOCAL}:${PROJECT_A}`,
      projects: [project],
      groupingSettings: DEFAULT_GROUPING,
      preferredEnvironmentId: ENV_LOCAL,
    });
    expect(resolved.active).toBe(project);
    expect(resolved.isAmbiguous).toBe(false);
  });
});

describe("drift & steering helpers", () => {
  it("detects spec drift when compiled context revision changes", () => {
    const wsBefore = makeSampleWorkspace("Original body.");
    const compiled = compileContext(wsBefore, "01-auth#login", "slice")!;
    const thread = makeThread({
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: compiled.revision,
      },
    });

    expect(isSpecThreadDrifted(thread, wsBefore)).toBe(false);
    expect(isSpecThreadDrifted(thread, null)).toBe(false);

    const wsAfter = makeSampleWorkspace("Updated body with new requirement.");
    expect(isSpecThreadDrifted(thread, wsAfter)).toBe(true);
  });

  it("detects steered threads from timestamps and user message counts", () => {
    const origin: ThreadSpecOrigin = {
      sectionRef: "01-auth#login",
      scope: "slice",
      revision: "rev-1",
    };
    const unsteered = makeThread({
      specOrigin: origin,
      createdAt: "2026-01-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: "2026-01-01T00:00:01.000Z",
    });
    const steered = makeThread({
      specOrigin: origin,
      createdAt: "2026-01-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: "2026-01-01T00:01:00.000Z",
    });

    expect(isSpecThreadSteered(unsteered)).toBe(false);
    expect(isSpecThreadSteered(steered)).toBe(true);
    expect(isThreadMessagesSteered(1)).toBe(false);
    expect(isThreadMessagesSteered(2)).toBe(true);
  });
});

describe("indexThreadsBySection & buildProjectOverviewModel", () => {
  it("groups threads by sectionRef and builds project overview counts", () => {
    const workspace = makeSampleWorkspace();
    const compiled = compileContext(workspace, "01-auth#login", "slice")!;

    const workingThread = makeThread({
      id: ThreadId.make("t-working"),
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: compiled.revision,
      },
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: "codex" as ProviderInstanceId,
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T00:05:00.000Z",
      },
    });

    const attentionDriftedThread = makeThread({
      id: ThreadId.make("t-attention"),
      hasPendingApprovals: true,
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: "stale-revision",
      },
    });

    const settledThread = makeThread({
      id: ThreadId.make("t-settled"),
      settledAt: "2026-01-01T00:10:00.000Z",
      specOrigin: {
        sectionRef: "01-auth#logout",
        scope: "slice",
        revision: "rev-old",
      },
    });

    const unlinkedThread = makeThread({
      id: ThreadId.make("t-unlinked"),
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    const threads = [workingThread, attentionDriftedThread, settledThread, unlinkedThread];
    const bySection = indexThreadsBySection(threads, workspace);

    const loginBucket = bySection.get("01-auth#login")!;
    expect(loginBucket.all).toHaveLength(2);
    expect(loginBucket.active).toHaveLength(2);
    expect(loginBucket.working).toEqual([workingThread]);
    expect(loginBucket.needsAttention).toEqual([attentionDriftedThread]);
    expect(loginBucket.driftedCount).toBe(1);

    const logoutBucket = bySection.get("01-auth#logout")!;
    expect(logoutBucket.settled).toEqual([settledThread]);
    expect(logoutBucket.active).toHaveLength(0);

    const overview = buildProjectOverviewModel({
      projectId: PROJECT_A,
      environmentId: ENV_LOCAL,
      threads,
      workspace,
    });

    expect(overview.needsAttention).toEqual([attentionDriftedThread]);
    expect(overview.working).toEqual([workingThread]);
    expect(overview.recentUnlinked).toEqual([unlinkedThread]);
    expect(overview.totalLinkedThreads).toBe(3);
    expect(overview.totalActiveThreads).toBe(3);
    expect(overview.specChapters).toEqual([
      {
        key: "01-auth",
        path: "01-auth.md",
        title: "Auth",
        sectionCount: 3,
        doneCount: 1,
        inProgressCount: 1,
        readyCount: 0,
        activeThreadCount: 2,
        attentionCount: 1,
        firstSectionRef: "01-auth#auth",
      },
    ]);
  });

  it("excludes settled and snoozed threads from needsAttention and working", () => {
    const workspace = makeSampleWorkspace();
    const settledWithApproval = makeThread({
      id: ThreadId.make("t-settled-approval"),
      settledAt: "2026-01-01T00:10:00.000Z",
      hasPendingApprovals: true,
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: "rev-1",
      },
    });
    const snoozedWithPlan = makeThread({
      id: ThreadId.make("t-snoozed-plan"),
      snoozedUntil: "2026-01-02T00:00:00.000Z",
      snoozedAt: "2026-01-01T00:00:00.000Z",
      hasActionableProposedPlan: true,
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: "rev-1",
      },
    });
    const snoozedWorking = makeThread({
      id: ThreadId.make("t-snoozed-working"),
      snoozedUntil: "2026-01-02T00:00:00.000Z",
      snoozedAt: "2026-01-01T00:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: "codex" as ProviderInstanceId,
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T00:05:00.000Z",
      },
      specOrigin: {
        sectionRef: "01-auth#login",
        scope: "slice",
        revision: "rev-1",
      },
    });

    const bySection = indexThreadsBySection([settledWithApproval], workspace);
    const loginBucket = bySection.get("01-auth#login")!;
    expect(loginBucket.needsAttention).toEqual([]);
    expect(loginBucket.working).toEqual([]);

    const overview = buildProjectOverviewModel({
      projectId: PROJECT_A,
      environmentId: ENV_LOCAL,
      threads: [settledWithApproval, snoozedWithPlan, snoozedWorking],
      workspace,
      now: "2026-01-01T12:00:00.000Z",
    });
    expect(overview.needsAttention).toEqual([]);
    expect(overview.working).toEqual([]);
  });

  it("counts threads under a moved section's current chapter via marker id", () => {
    const workspace = makeSampleWorkspace();
    const movedThread = makeThread({
      id: ThreadId.make("t-moved"),
      hasPendingApprovals: true,
      specOrigin: {
        sectionRef: "00-old-chapter#login",
        scope: "slice",
        revision: "rev-1",
      },
    });

    const overview = buildProjectOverviewModel({
      projectId: PROJECT_A,
      environmentId: ENV_LOCAL,
      threads: [movedThread],
      workspace,
    });

    expect(overview.specChapters[0]?.key).toBe("01-auth");
    expect(overview.specChapters[0]?.activeThreadCount).toBe(1);
    expect(overview.specChapters[0]?.attentionCount).toBe(1);
  });
});

describe("conflict-safe spec undo stack", () => {
  function makeEntry(index: number): SpecUndoEntry {
    return {
      path: "01-auth.md",
      beforeContent: `v${index}`,
      afterContent: `v${index + 1}`,
      beforeHash: `hash-${index}`,
      afterHash: `hash-${index + 1}`,
      selectedRefBefore: "01-auth#login",
      selectedRefAfter: "01-auth#login",
      label: `Edit ${index}`,
    };
  }

  it("enforces conflict-safe hash checks for undo and redo", () => {
    const entry = makeEntry(1);
    expect(canApplyUndoEntry(entry, "hash-2")).toBe(true);
    expect(canApplyUndoEntry(entry, "external-edit-hash")).toBe(false);
    expect(canApplyUndoEntry(entry, null)).toBe(false);

    expect(canApplyRedoEntry(entry, "hash-1")).toBe(true);
    expect(canApplyRedoEntry(entry, "external-edit-hash")).toBe(false);
  });

  it("pushes, undoes, redoes, clears future on new push, and caps history at 100 entries", () => {
    let stack = EMPTY_UNDO_STACK;
    const e1 = makeEntry(1);
    const e2 = makeEntry(2);

    stack = pushSpecUndo(stack, e1);
    stack = pushSpecUndo(stack, e2);
    expect(peekSpecUndo(stack)).toBe(e2);
    expect(peekSpecRedo(stack)).toBeUndefined();

    stack = commitSpecUndo(stack);
    expect(peekSpecUndo(stack)).toBe(e1);
    expect(peekSpecRedo(stack)).toBe(e2);

    stack = commitSpecRedo(stack);
    expect(peekSpecUndo(stack)).toBe(e2);
    expect(peekSpecRedo(stack)).toBeUndefined();

    stack = commitSpecUndo(stack);
    stack = pushSpecUndo(stack, makeEntry(3));
    expect(peekSpecRedo(stack)).toBeUndefined();

    let capped = EMPTY_UNDO_STACK;
    for (let i = 0; i < MAX_SPEC_UNDO_ENTRIES + 15; i += 1) {
      capped = pushSpecUndo(capped, makeEntry(i));
    }
    expect(capped.past).toHaveLength(MAX_SPEC_UNDO_ENTRIES);
    expect(capped.past[0]?.label).toBe("Edit 15");
    expect(peekSpecUndo(capped)?.label).toBe(`Edit ${MAX_SPEC_UNDO_ENTRIES + 14}`);
  });
});

describe("rankSearchSections", () => {
  it("ranks title-prefix matches ahead of title-substring, ref/chapter, and body matches, and respects limit", () => {
    const content = [
      "# Overview",
      "",
      "## Body Hit",
      "Mentions auth in the body text.",
      "",
      "## User Authentication",
      "Title includes auth.",
      "",
      "## Auth Flow",
      "Title starts with auth.",
      "",
    ].join("\n");
    const ws = buildWorkspace([
      { path: "01-spec.md", content, hash: hashText(content), mtimeMs: 1 },
    ]);

    const ranked = rankSearchSections(ws, "auth");
    expect(ranked.map((s) => s.title)).toEqual(["Auth Flow", "User Authentication", "Body Hit"]);

    expect(rankSearchSections(ws, "auth", 2).map((s) => s.title)).toEqual([
      "Auth Flow",
      "User Authentication",
    ]);
    expect(rankSearchSections(null, "auth")).toEqual([]);
  });
});

describe("splitProposals", () => {
  it("partitions pending and declined proposals by thread + key + proposed hash", () => {
    const base = "# Intro\nOld body.\n";
    const proposed = "# Intro\nNew body.\n\n## Added\nExtra section.\n";
    const files = [
      {
        path: "01-intro.md",
        baseContent: base,
        proposedContent: proposed,
        currentContent: base,
      },
    ];
    const currentFiles = [{ path: "01-intro.md", content: base, hash: hashText(base), mtimeMs: 1 }];

    const initial = splitProposals(files, currentFiles, "thread-1", new Set());
    expect(initial.pending).toHaveLength(2);
    expect(initial.declined).toHaveLength(0);

    const declinedId = declinedProposalId("thread-1", initial.pending[0]!);
    const filtered = splitProposals(files, currentFiles, "thread-1", new Set([declinedId]));
    expect(filtered.pending).toHaveLength(1);
    expect(filtered.declined).toHaveLength(1);
    expect(filtered.declined[0]?.key).toBe(initial.pending[0]?.key);
  });
});

describe("spec edit sessions", () => {
  const initial = { path: "a.md", savedHash: "h0", savedValue: "a" };
  const clean = createSpecEditSession(initial);
  const step = transitionSpecEditSession<string>;
  const dirty = step(clean, { type: "EDIT", value: "b" });
  const saving = step(dirty, { type: "SAVE_START" });
  const newer = step(saving, { type: "EDIT", value: "c" });
  const remote = { type: "REMOTE_SYNC", hash: "remote", value: "external" } as const;
  const conflict = {
    type: "SAVE_CONFLICT",
    remoteHash: "remote",
    remoteValue: "external",
    message: "changed",
  } as const;

  it("reverts drafts and advances the base without replacing a newer edit", () => {
    expect(step(clean, { type: "EDIT", value: "A", equals: (a, b) => a.toLowerCase() === b })).toBe(
      clean,
    );
    expect(step(dirty, { type: "EDIT", value: "a" })).toEqual(clean);
    expect(saving).toMatchObject({ kind: "saving", inFlightValue: "b" });
    expect(newer.kind).toBe("savingDirty");
    expect(step(newer, { type: "EDIT", value: "b" })).toEqual(saving);
    const latest = step(newer, { type: "EDIT", value: "d" });
    const next = step(latest, { type: "SAVE_OK", savedHash: "h1", savedValue: "B" });
    expect(next).toMatchObject({
      kind: "dirty",
      savedHash: "h1",
      savedValue: "B",
      draftValue: "d",
    });
    expect(
      step(step(next, { type: "SAVE_START" }), {
        type: "SAVE_OK",
        savedHash: "h2",
        savedValue: "D",
      }),
    ).toMatchObject({ kind: "clean", draftValue: "D" });
  });

  it("reloads only clean sessions and preserves drafts on errors and conflicts", () => {
    const loaded = step(clean, remote);
    expect(loaded).toMatchObject({ kind: "clean", draftValue: "external", savedHash: "remote" });
    expect(step(dirty, { type: "DISCARD" })).toEqual(clean);
    expect(step(step(dirty, remote), { type: "ACCEPT_REMOTE" })).toEqual(loaded);
    for (const state of [saving, newer]) {
      const failed = step(state, { type: "SAVE_ERROR", message: "offline" });
      expect(failed).toMatchObject({
        kind: "dirty",
        draftValue: state.draftValue,
        errorMessage: "offline",
      });
      const blocked = step(state, conflict);
      expect(blocked).toMatchObject({ kind: "conflict", draftValue: state.draftValue });
      for (const local of [dirty, state, blocked])
        expect(step(local, remote).draftValue).toBe(local.draftValue);
      expect(step(blocked, { type: "ACCEPT_REMOTE" })).toEqual(loaded);
      expect(step(blocked, { type: "DISCARD" })).toEqual(clean);
      const edited = step(blocked, { type: "EDIT", value: "retry" });
      expect(edited.kind).toBe("dirty");
      expect(edited).not.toHaveProperty("conflictMessage");
    }
  });

  it("saves after StrictMode disposes and resubscribes the same controller", async () => {
    const controller = new SpecSaveController({
      ...initial,
      save: ({ value }) => Promise.resolve({ type: "SAVE_OK", savedHash: "h1", savedValue: value }),
    });
    const states: string[] = [];
    controller.subscribe(() => states.push("stale"));
    controller.dispose();
    controller.subscribe(() => states.push(controller.getState().kind));
    controller.edit("b");
    expect(await controller.flush()).toBe(true);
    expect(controller.getState()).toMatchObject({
      kind: "clean",
      savedValue: "b",
      savedHash: "h1",
    });
    expect(states).toEqual(["dirty", "saving", "clean"]);
  });

  it("saves edits made during a conflict overwrite against the new hash", async () => {
    const overwrite = Promise.withResolvers<SpecSaveResult<string>>();
    const writes: string[] = [];
    const controller = new SpecSaveController({
      ...initial,
      save: ({ value, savedHash }) => {
        writes.push(`${savedHash}:${value}`);
        if (writes.length === 1) return Promise.resolve(conflict);
        if (writes.length === 2) return overwrite.promise;
        return Promise.resolve({ type: "SAVE_OK", savedHash: "h2", savedValue: value });
      },
    });
    controller.edit("b");
    expect(await controller.flush()).toBe(false);
    controller.rebaseSavedHash(conflict.remoteHash);
    const flush = controller.flush();
    controller.edit("c");
    expect(controller.getState().kind).toBe("savingDirty");
    overwrite.resolve({ type: "SAVE_OK", savedHash: "h1", savedValue: "b" });
    expect(await flush).toBe(true);
    expect(writes).toEqual(["h0:b", "remote:b", "h1:c"]);
    expect(controller.getState()).toMatchObject({
      kind: "clean",
      savedValue: "c",
      savedHash: "h2",
    });
  });

  it("shares a flush through the debounced write and coalesced follow-up", async () => {
    const first = Promise.withResolvers<SpecSaveResult<string>>();
    const second = Promise.withResolvers<SpecSaveResult<string>>();
    const started = Promise.withResolvers<void>();
    const writes: string[] = [];
    const controller = new SpecSaveController({
      ...initial,
      debounceMs: 500,
      save: ({ value, savedHash }) => {
        writes.push(`${savedHash}:${value}`);
        if (writes.length === 1) return first.promise;
        started.resolve();
        return second.promise;
      },
    });
    const { subscribe, getState } = controller;
    const states: string[] = [];
    const unsubscribe = subscribe(() => states.push(getState().kind));
    controller.edit("b");
    controller.edit("c");
    expect(writes).toEqual([]);
    const flush = controller.flush();
    controller.edit("d");
    controller.edit("e");
    expect(controller.flush()).toBe(flush);
    expect(writes).toEqual(["h0:c"]);
    first.resolve({ type: "SAVE_OK", savedHash: "h1", savedValue: "c" });
    await started.promise;
    expect(writes).toEqual(["h0:c", "h1:e"]);
    expect(controller.flush()).toBe(flush);
    second.resolve({ type: "SAVE_OK", savedHash: "h2", savedValue: "e" });
    expect(await flush).toBe(true);
    expect(getState()).toMatchObject({ kind: "clean", savedHash: "h2", draftValue: "e" });
    expect(states.at(-1)).toBe("clean");
    unsubscribe();
    controller.dispose();
  });

  it("stops on errors and conflicts until explicitly recovered", async () => {
    let attempts = 0;
    const controller = new SpecSaveController({
      ...initial,
      save: () => {
        if (++attempts === 1) return Promise.reject(new Error("offline"));
        return Promise.resolve(conflict);
      },
    });
    controller.edit("b");
    expect(await controller.flush()).toBe(false);
    expect(controller.getState()).toMatchObject({ kind: "dirty", draftValue: "b" });
    expect(await controller.flush()).toBe(false);
    expect(controller.getState()).toMatchObject({ kind: "conflict", draftValue: "b" });
    expect(await controller.flush()).toBe(false);
    expect(attempts).toBe(2);
    controller.dispatch({ type: "ACCEPT_REMOTE" });
    expect(await controller.flush()).toBe(true);
    controller.dispose();
  });
});

it("resolves named and path backlinks once per section and tracks referenced context drift", () => {
  const diagram = {
    kind: "diagram",
    path: "diagrams/login.png",
    name: "login",
    hash: "a",
    contextHash: "ctx",
    summaryText: "flow",
    sizeBytes: 1,
    mtimeMs: 1,
  } as const;
  const chart = { ...diagram, kind: "statechart", path: "charts/login.machine.json" } as const;
  const files = [
    "# One\n[[diagram:login]] [[diagrams/login.png]] [[statechart:login]]",
    "# Two\n[[charts/login.machine.json]] [[diagrams/login.png]]\n## Other\n[[diagram:missing]]",
  ].map((content, i) => ({ path: `ch${i}.md`, content, hash: hashText(content), mtimeMs: 1 }));
  const ws = buildWorkspace(files, undefined, [diagram, chart]);
  for (const artifact of [diagram, chart]) {
    expect(listSpecArtifactsByKind(ws, artifact.kind)).toEqual([artifact]);
    expect(findArtifactBacklinks(ws, artifact.kind, artifact.path).map((s) => s.title)).toEqual([
      "One",
      "Two",
    ]);
  }
  expect(listSpecArtifactsByKind(null, "diagram")).toEqual([]);
  const sectionRef = ws.sections[0]!.ref;
  const revision = compileContext(ws, sectionRef, "slice")!.revision;
  const thread = makeThread({ specOrigin: { sectionRef, scope: "slice", revision } });
  expect(isSpecThreadDrifted(thread, ws)).toBe(false);
  expect(
    isSpecThreadDrifted(thread, buildWorkspace(files, ws, [{ ...diagram, hash: "new" }, chart])),
  ).toBe(false);
  expect(
    isSpecThreadDrifted(
      thread,
      buildWorkspace(files, ws, [
        { ...diagram, contextHash: "new", summaryText: "updated" },
        chart,
      ]),
    ),
  ).toBe(true);
});
