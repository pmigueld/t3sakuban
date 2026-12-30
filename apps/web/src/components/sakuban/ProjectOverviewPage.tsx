import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  buildProjectOverviewModel,
  indexThreadsBySection,
  resolveProjectCheckouts,
} from "@t3tools/client-runtime/sakuban";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { getSection, type RunScope, type Section } from "@t3tools/shared/sakuban";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { T, Var, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  Columns3Icon,
  FileTextIcon,
  GitBranchIcon,
  PlusIcon,
  Redo2Icon,
  SettingsIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SidebarInset, useSidebar } from "~/components/ui/sidebar";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment, sakubanProjectThreadsAtom } from "~/state/sakuban";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { GeminiOverviewHub } from "./GeminiOverviewHub";
import { SakubanCardFooter } from "./SakubanCardFooter";
import { SakubanCheckoutPicker } from "./SakubanCheckoutPicker";
import { SakubanColumnsCanvas } from "./SakubanColumnsCanvas";
import { SakubanCompareView } from "./SakubanCompareView";
import { SakubanHistorySheet, SakubanProposalsSheet } from "./SakubanDialogs";
import { SakubanDocumentView } from "./SakubanDocumentView";
import { SakubanEmptySpecCard } from "./SakubanEmptySpecCard";
import { isEditableTarget } from "./sakubanKeys";
import { SakubanLaunchPopover } from "./SakubanLaunchPopover";
import { SakubanSearchInput } from "./SakubanSearchInput";
import { SakubanSectionMeta } from "./SakubanSectionMeta";
import { useSakubanWorkspace } from "./useSakubanWorkspace";

type SakubanPageView = "overview" | "board";
type SakubanBoardMode = "columns" | "document" | "compare";

const NO_PROJECT_THREADS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(
  Atom.withLabel("sakuban:no-project-threads"),
);

export function ProjectOverviewPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const sidebar = useSidebar();
  const { projectKey } = useParams({ from: "/_chat/projects/$projectKey" });
  const search = useSearch({ from: "/_chat/projects/$projectKey" });

  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { environments } = useEnvironments();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const preferredEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);

  const environmentLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.label]),
  );

  const resolved = resolveProjectCheckouts({
    projectKey,
    projects,
    groupingSettings,
    preferredEnvironmentId,
    requestedEnvironmentId: search.env,
    requestedProjectId: search.project,
    environmentLabelById,
  });

  const activeProject = resolved.active;
  const environmentId = activeProject?.environmentId ?? null;
  const projectId = activeProject?.id ?? null;

  const projectThreads = useAtomValue(
    environmentId !== null && projectId !== null
      ? sakubanProjectThreadsAtom(scopeProjectRef(environmentId, projectId))
      : NO_PROJECT_THREADS_ATOM,
  );

  const controller = useSakubanWorkspace({ environmentId, projectId });
  const workspace = controller.workspace;

  const workspaceMetaQuery = useEnvironmentQuery(
    environmentId !== null && projectId !== null
      ? sakubanEnvironment.workspaceQuery({ environmentId, input: { projectId } })
      : null,
  );
  const gitBranch = workspaceMetaQuery.data?.git?.branch ?? null;

  const activeView: SakubanPageView =
    search.view ?? (search.section || search.mode ? "board" : "overview");
  const boardMode: SakubanBoardMode = search.mode ?? "columns";

  const [editingRef, setEditingRef] = useState<string | null>(null);
  const [launchRef, setLaunchRef] = useState<string | null>(null);
  const [scope, setScope] = useState<RunScope>("slice");
  const [revealKey, setRevealKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [proposalsThreadId, setProposalsThreadId] = useState<ThreadId | null>(null);
  const [compareThreadIds, setCompareThreadIds] = useState<ReadonlyArray<ThreadId> | null>(null);

  const effectiveSelectedRef =
    search.section !== undefined && workspace && getSection(workspace, search.section)
      ? search.section
      : (workspace?.sections[0]?.ref ?? null);

  const selectedSection = workspace ? getSection(workspace, effectiveSelectedRef) : null;
  const runOpen = launchRef !== null && launchRef === effectiveSelectedRef;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- collapses the app sidebar while the full-bleed Sakuban Board is open and restores it after
  useEffect(() => {
    if (activeView !== "board") return;
    const wasOpen = sidebar.open && !sidebar.isMobile;
    if (wasOpen) sidebar.setOpen(false);
    return () => {
      if (wasOpen) sidebar.setOpen(true);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- sync sidebar collapse on entering/leaving board view
  }, [activeView]);

  const overview =
    environmentId !== null && projectId !== null
      ? buildProjectOverviewModel({
          environmentId,
          projectId,
          threads: projectThreads,
          workspace,
        })
      : null;

  const liveProjectThreads = projectThreads.filter((t) => t.archivedAt === null);

  const threadsBySection = indexThreadsBySection(liveProjectThreads, workspace);

  const updateSearch = (
    patch: Partial<{
      view: SakubanPageView | undefined;
      mode: SakubanBoardMode | undefined;
      env: string | undefined;
      project: string | undefined;
      section: string | undefined;
      thread: string | undefined;
    }>,
    options?: { replace?: boolean },
  ) => {
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
      search: { ...search, ...patch },
      replace: options?.replace ?? false,
    });
  };

  const handleSwitchView = (nextView: SakubanPageView) => {
    if (nextView === "overview") {
      updateSearch({ view: "overview", mode: undefined });
    } else {
      updateSearch({ view: "board" });
    }
  };

  const handleSwitchBoardMode = (nextMode: SakubanBoardMode) => {
    setLaunchRef(null);
    updateSearch({ view: "board", mode: nextMode }, { replace: true });
  };

  const handleSelectSection = (ref: string) => {
    if (launchRef !== null && launchRef !== ref) {
      setLaunchRef(null);
    }
    updateSearch({ view: "board", section: ref }, { replace: true });
  };

  const handleSearchSelectSection = (ref: string) => {
    handleSelectSection(ref);
    setRevealKey((prev) => prev + 1);
  };

  const handleOpenBoard = (sectionRef?: string) => {
    setCompareThreadIds(null);
    updateSearch({
      view: "board",
      mode: "columns",
      ...(sectionRef ? { section: sectionRef } : {}),
    });
  };

  const handleOpenCompare = (sectionRef: string, threadIds?: ReadonlyArray<ThreadId>) => {
    setLaunchRef(null);
    setCompareThreadIds(threadIds && threadIds.length >= 2 ? threadIds : null);
    updateSearch({
      view: "board",
      mode: "compare",
      section: sectionRef,
    });
  };

  const handleOpenThread = (threadId: ThreadId) => {
    if (!environmentId) return;
    if (!sidebar.isMobile) sidebar.setOpen(true);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const handleSelectCheckout = (nextEnv: EnvironmentId, nextProject: ProjectId) => {
    updateSearch({ env: nextEnv, project: nextProject });
  };

  const handleCreateNewThread = () => {
    if (!environmentId || !projectId) return;
    if (!sidebar.isMobile) sidebar.setOpen(true);
    void handleNewThread(scopeProjectRef(environmentId, projectId));
  };

  const handleOpenComposerFromLaunch = (compiledText: string) => {
    if (!environmentId || !projectId) return;
    setLaunchRef(null);
    if (!sidebar.isMobile) sidebar.setOpen(true);
    void handleNewThread(scopeProjectRef(environmentId, projectId), {
      prompt: compiledText,
      envMode: controller.hasGit ? "worktree" : "local",
      environmentSelection: "manual",
    });
  };

  const handleOpenSettings = () => {
    void navigate({
      to: "/settings/projects",
      search: { project: projectKey },
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds board-level R (Run), Escape, and Cmd+Z / Cmd+Shift+Z keyboard shortcuts
  useEffect(() => {
    if (activeView !== "board" || boardMode === "compare") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (launchRef !== null) {
          event.preventDefault();
          setLaunchRef(null);
        } else if (editingRef !== null) {
          event.preventDefault();
          setEditingRef(null);
        }
        return;
      }

      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z") {
        if (isEditableTarget(event.target)) return;
        event.preventDefault();
        if (event.shiftKey) {
          if (controller.canRedo && !controller.saving) {
            void controller.redo().then((ref) => {
              if (ref) handleSelectSection(ref);
            });
          }
        } else if (controller.canUndo && !controller.saving) {
          void controller.undo().then((ref) => {
            if (ref) handleSelectSection(ref);
          });
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isEditableTarget(event.target)) return;
      if (event.key.toLowerCase() === "r" && effectiveSelectedRef && boardMode === "columns") {
        event.preventDefault();
        setLaunchRef((prev) => (prev === effectiveSelectedRef ? null : effectiveSelectedRef));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeView,
    boardMode,
    controller,
    editingRef,
    effectiveSelectedRef,
    handleSelectSection,
    launchRef,
  ]);

  const renderCardMeta = (section: Section, isSelected: boolean) => (
    <SakubanSectionMeta
      section={section}
      threads={threadsBySection.get(section.ref)}
      isSelected={isSelected}
      onStartEdit={(ref) => setEditingRef(ref)}
      onSetStatus={(ref, status) => {
        void controller.setStatus(ref, status);
      }}
      onDelete={(ref) => {
        void controller.deleteSectionByRef(ref);
      }}
    />
  );

  const selectedThreads = selectedSection
    ? (threadsBySection.get(selectedSection.ref)?.all ?? [])
    : [];
  const selectedActiveThreads = selectedSection
    ? (threadsBySection.get(selectedSection.ref)?.active ?? [])
    : [];
  const compareThreads =
    compareThreadIds !== null
      ? selectedThreads.filter((t) => compareThreadIds.includes(t.id))
      : selectedThreads;
  const effectiveCompareThreads = compareThreads.length >= 2 ? compareThreads : selectedThreads;

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col">
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {activeProject ? (
            <ProjectFavicon project={activeProject} className="size-4 shrink-0" />
          ) : null}
          <h1 className="truncate text-sm font-semibold text-foreground">{resolved.displayName}</h1>
          <SakubanCheckoutPicker
            candidates={resolved.candidates}
            activeEnvironmentId={environmentId}
            activeProjectId={projectId}
            onSelectCheckout={handleSelectCheckout}
          />
          <div
            role="tablist"
            aria-label={gt`Project view`}
            className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "overview"}
              onClick={() => handleSwitchView("overview")}
              className={`rounded px-2.5 py-0.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                activeView === "overview"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <T>Overview</T>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "board"}
              onClick={() => handleSwitchView("board")}
              className={`rounded px-2.5 py-0.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                activeView === "board"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <T>Board</T>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={!activeProject}
            onClick={handleCreateNewThread}
          >
            <PlusIcon />
            <T>Thread</T>
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Project settings`}
            onClick={handleOpenSettings}
          >
            <SettingsIcon />
          </Button>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {!activeProject ? (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
            <T>Project not found.</T>
          </div>
        ) : activeView === "overview" ? (
          overview ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <GeminiOverviewHub
                projectTitle={resolved.displayName}
                gitBranch={gitBranch}
                dirtySpecCount={controller.dirtySpecFiles.length}
                overview={overview}
                workspace={workspace}
                threadsBySection={threadsBySection}
                onOpenBoard={handleOpenBoard}
                onOpenThread={handleOpenThread}
                onOpenCompare={handleOpenCompare}
              />
            </div>
          ) : null
        ) : controller.isPending && !workspace ? (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
            <T>Loading project spec…</T>
          </div>
        ) : !workspace || workspace.chapters.length === 0 ? (
          <SakubanEmptySpecCard
            specDir={controller.specDir}
            saving={controller.saving}
            onCreateFirstChapter={async (title, body) => {
              const ref = await controller.createFirstChapter(title, body);
              if (ref) handleSelectSection(ref);
            }}
          />
        ) : (
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background/80 px-4 py-1.5">
              <div className="flex shrink-0 items-center gap-2">
                {boardMode === "compare" ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => handleSwitchBoardMode("columns")}
                  >
                    <ArrowLeftIcon />
                    <T>Back to board</T>
                  </Button>
                ) : (
                  <div className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => handleSwitchBoardMode("columns")}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                        boardMode === "columns"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Columns3Icon className="size-3.5" />
                      <T>Columns</T>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchBoardMode("document")}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                        boardMode === "document"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <FileTextIcon className="size-3.5" />
                      <T>Document</T>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5">
                {boardMode !== "compare" ? (
                  <>
                    <SakubanSearchInput
                      workspace={workspace}
                      selectedRef={effectiveSelectedRef}
                      onSelectSection={handleSearchSelectSection}
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Undo (⌘Z)`}
                      disabled={!controller.canUndo || controller.saving}
                      onClick={() => {
                        void controller.undo().then((ref) => {
                          if (ref) handleSelectSection(ref);
                        });
                      }}
                    >
                      <Undo2Icon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Redo (⌘⇧Z)`}
                      disabled={!controller.canRedo || controller.saving}
                      onClick={() => {
                        void controller.redo().then((ref) => {
                          if (ref) handleSelectSection(ref);
                        });
                      }}
                    >
                      <Redo2Icon />
                    </Button>
                  </>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center justify-end">
                {gitBranch || controller.dirtySpecFiles.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setHistoryOpen(true)}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {gitBranch ? (
                      <span
                        dir="ltr"
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono"
                      >
                        <GitBranchIcon className="size-3 shrink-0" />
                        {gitBranch}
                      </span>
                    ) : null}
                    {controller.dirtySpecFiles.length > 0 ? (
                      <Badge size="sm" variant="warning">
                        +<Var>{controller.dirtySpecFiles.length}</Var>
                      </Badge>
                    ) : null}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              {boardMode === "compare" && selectedSection && environmentId && projectId ? (
                <SakubanCompareView
                  environmentId={environmentId}
                  projectId={projectId}
                  workspace={workspace}
                  files={controller.files}
                  section={selectedSection}
                  threads={effectiveCompareThreads}
                  onOpenThread={handleOpenThread}
                  onSelectSection={handleSelectSection}
                  onProposalApplied={controller.refresh}
                />
              ) : boardMode === "document" ? (
                <SakubanDocumentView
                  workspace={workspace}
                  selectedRef={effectiveSelectedRef}
                  editingRef={editingRef}
                  scope={scope}
                  contextHighlight={false}
                  saving={controller.saving}
                  onSelectSection={handleSelectSection}
                  onStartEdit={(ref) => setEditingRef(ref)}
                  onCancelEdit={() => setEditingRef(null)}
                  onSaveSection={async (ref, title, body) => {
                    const saved = await controller.saveSection(ref, title, body);
                    if (saved) setEditingRef(null);
                  }}
                />
              ) : (
                <SakubanColumnsCanvas
                  workspace={workspace}
                  selectedRef={effectiveSelectedRef}
                  editingRef={editingRef}
                  scope={scope}
                  contextHighlight={runOpen}
                  saving={controller.saving}
                  revealKey={String(revealKey)}
                  showTrail={true}
                  onSelectSection={handleSelectSection}
                  onStartEdit={(ref) => setEditingRef(ref)}
                  onCancelEdit={() => setEditingRef(null)}
                  onSaveSection={async (ref, title, body) => {
                    const saved = await controller.saveSection(ref, title, body);
                    if (saved) setEditingRef(null);
                  }}
                  onAddSibling={async (ref, position) => {
                    const created = await controller.addSiblingSection(ref, position);
                    if (created) {
                      handleSelectSection(created);
                      setEditingRef(created);
                    }
                  }}
                  onAddChild={async (ref) => {
                    const created = await controller.addChildSection(ref);
                    if (created) {
                      handleSelectSection(created);
                      setEditingRef(created);
                    }
                  }}
                  onAddFirstSection={async (chapterKey) => {
                    const created = await controller.addFirstSection(chapterKey);
                    if (created) {
                      handleSelectSection(created);
                      setEditingRef(created);
                    }
                  }}
                  onMoveSibling={(ref, dir) => controller.moveSectionSibling(ref, dir)}
                  onRelocateCard={async (fromRef, targetRef, placement) => {
                    const moved = await controller.relocateCard(fromRef, targetRef, placement);
                    if (moved) handleSelectSection(moved);
                  }}
                  renderCardMeta={renderCardMeta}
                  renderCardFooter={(section) => (
                    <SakubanCardFooter
                      section={section}
                      threads={threadsBySection.get(section.ref)}
                      workspace={workspace}
                      files={controller.files}
                      runOpen={launchRef === section.ref}
                      onEdit={() => setEditingRef(section.ref)}
                      onRun={() =>
                        setLaunchRef((prev) => (prev === section.ref ? null : section.ref))
                      }
                      onCompare={() => handleOpenCompare(section.ref)}
                      onOpenThread={handleOpenThread}
                      onOpenProposals={(threadId) => setProposalsThreadId(threadId)}
                    />
                  )}
                  renderCardPopover={(section) =>
                    launchRef === section.ref && environmentId && projectId ? (
                      <SakubanLaunchPopover
                        environmentId={environmentId}
                        projectId={projectId}
                        workspace={workspace}
                        section={section}
                        scope={scope}
                        onScopeChange={setScope}
                        onLaunched={() => setLaunchRef(null)}
                        onOpenComposer={handleOpenComposerFromLaunch}
                        onClose={() => setLaunchRef(null)}
                      />
                    ) : null
                  }
                />
              )}
            </div>
          </>
        )}
      </div>

      {environmentId && projectId ? (
        <>
          <SakubanHistorySheet
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            environmentId={environmentId}
            projectId={projectId}
            section={selectedSection}
            gitBranch={gitBranch}
            dirtySpecFiles={controller.dirtySpecFiles}
            onCheckpoint={controller.checkpoint}
          />
          <SakubanProposalsSheet
            open={proposalsThreadId !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setProposalsThreadId(null);
            }}
            environmentId={environmentId}
            projectId={projectId}
            section={selectedSection}
            threads={selectedActiveThreads}
            selectedThreadId={proposalsThreadId}
            onSelectThread={(threadId) => setProposalsThreadId(threadId)}
            currentFiles={controller.files}
            onApplied={controller.refresh}
          />
        </>
      ) : null}
    </SidebarInset>
  );
}
