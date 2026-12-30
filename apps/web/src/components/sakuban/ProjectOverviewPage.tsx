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
  LayersIcon,
  PanelRightIcon,
  PlayIcon,
  PlusIcon,
  Redo2Icon,
  SearchIcon,
  SettingsIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SidebarInset, useSidebar } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment } from "~/state/sakuban";
import { environmentThreadShells } from "~/state/threads";
import { GeminiOverviewHub } from "./GeminiOverviewHub";
import { GeminiQuickSwitcher } from "./GeminiQuickSwitcher";
import { GeminiSectionDrawer, type GeminiDrawerTab } from "./GeminiSectionDrawer";
import { SakubanCheckoutPicker } from "./SakubanCheckoutPicker";
import { SakubanColumnsCanvas } from "./SakubanColumnsCanvas";
import { SakubanCompareView } from "./SakubanCompareView";
import { SakubanDocumentView } from "./SakubanDocumentView";
import { SakubanEmptySpecCard } from "./SakubanEmptySpecCard";
import { SakubanLaunchPopover } from "./SakubanLaunchPopover";
import { useSakubanWorkspace } from "./useSakubanWorkspace";

type SakubanPageView = "overview" | "board";
type SakubanBoardMode = "columns" | "document" | "compare";

const MIN_DOCK_CHAT_WINDOW_WIDTH = 1190;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
    return true;
  }
  return target.closest('[role="dialog"], [role="menu"], [role="listbox"]') !== null;
}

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
  const allThreads = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);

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
  const [scope] = useState<RunScope>("slice");
  const [contextHighlight, setContextHighlight] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<GeminiDrawerTab>("threads");
  const [dockedThreadId, setDockedThreadId] = useState<ThreadId | null>(null);
  const [compareThreadIds, setCompareThreadIds] = useState<ReadonlyArray<ThreadId> | null>(null);
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : MIN_DOCK_CHAT_WINDOW_WIDTH,
  );

  const canDockChat = windowWidth >= MIN_DOCK_CHAT_WINDOW_WIDTH;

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks viewport width to enforce the 768px 3-column minimum before docking chat
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the global ] keyboard shortcut to toggle the Sakuban inspector drawer
  useEffect(() => {
    if (activeView !== "board" || quickSwitcherOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "]") return;
      if (isEditableKeyboardTarget(event.target)) return;
      event.preventDefault();
      setDrawerOpen((open) => !open);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeView, quickSwitcherOpen]);

  const effectiveSelectedRef =
    search.section !== undefined && workspace && getSection(workspace, search.section)
      ? search.section
      : (workspace?.sections[0]?.ref ?? null);

  const selectedSection = workspace ? getSection(workspace, effectiveSelectedRef) : null;

  const overview =
    environmentId !== null && projectId !== null
      ? buildProjectOverviewModel({
          environmentId,
          projectId,
          threads: allThreads,
          workspace,
        })
      : null;

  const projectThreads =
    environmentId !== null && projectId !== null
      ? allThreads.filter(
          (t) =>
            t.environmentId === environmentId &&
            t.projectId === projectId &&
            t.deletedAt === null &&
            t.archivedAt === null,
        )
      : [];

  const threadsBySection = indexThreadsBySection(projectThreads, workspace);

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
    updateSearch({ view: "board", mode: nextMode }, { replace: true });
  };

  const handleSelectSection = (ref: string) => {
    setDockedThreadId(null);
    updateSearch({ view: "board", section: ref }, { replace: true });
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
    setCompareThreadIds(threadIds && threadIds.length >= 2 ? threadIds : null);
    updateSearch({
      view: "board",
      mode: "compare",
      section: sectionRef,
    });
  };

  const handleOpenThread = (threadId: ThreadId) => {
    if (!environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const handleSelectThreadFromDrawer = (threadId: ThreadId) => {
    if (canDockChat) {
      setDockedThreadId(threadId);
    } else {
      handleOpenThread(threadId);
    }
  };

  const handleSelectCheckout = (nextEnv: EnvironmentId, nextProject: ProjectId) => {
    updateSearch({ env: nextEnv, project: nextProject });
  };

  const handleCreateNewThread = () => {
    if (!environmentId || !projectId) return;
    void handleNewThread(scopeProjectRef(environmentId, projectId));
  };

  const handleOpenSettings = () => {
    void navigate({
      to: "/settings/projects",
      search: { project: projectKey },
    });
  };

  const openDrawerForSection = (sectionRef: string, tab: GeminiDrawerTab) => {
    if (sectionRef !== effectiveSelectedRef) {
      handleSelectSection(sectionRef);
    }
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const renderCardMeta = (section: Section, isSelected: boolean) => {
    const bucket = threadsBySection.get(section.ref);
    const totalCount = bucket?.all.length ?? 0;
    const activeCount = bucket?.active.length ?? 0;
    const attentionCount = bucket?.needsAttention.length ?? 0;
    const driftedCount = bucket?.driftedCount ?? 0;

    return (
      <div className="flex items-center gap-1">
        {section.status ? (
          <Badge size="sm" variant="secondary">
            {section.status}
          </Badge>
        ) : null}

        {totalCount > 0 ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openDrawerForSection(section.ref, "threads");
            }}
            className="inline-flex items-center gap-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            aria-label={gt`Inspect section threads`}
          >
            {attentionCount > 0 ? (
              <Badge size="sm" variant="warning">
                {attentionCount}
              </Badge>
            ) : activeCount > 0 ? (
              <Badge size="sm" variant="info">
                {activeCount}
              </Badge>
            ) : (
              <Badge size="sm" variant="outline">
                {totalCount}
              </Badge>
            )}
            {driftedCount > 0 ? (
              <Badge size="sm" variant="warning">
                <T>Drift</T>
              </Badge>
            ) : null}
          </button>
        ) : null}

        {isSelected ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Run agent on section (R)`}
            onClick={(event) => {
              event.stopPropagation();
              setLaunchRef((prev) => (prev === section.ref ? null : section.ref));
            }}
          >
            <PlayIcon />
          </Button>
        ) : null}
      </div>
    );
  };

  const selectedThreads = selectedSection
    ? (threadsBySection.get(selectedSection.ref)?.all ?? [])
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
              className={`rounded px-2.5 py-0.5 font-medium transition-colors ${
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
              className={`rounded px-2.5 py-0.5 font-medium transition-colors ${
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
                onNewThread={handleCreateNewThread}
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
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-4 py-1.5">
              <div className="flex items-center gap-2">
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
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors ${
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
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors ${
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

                {boardMode !== "compare" ? (
                  <>
                    <Button
                      size="xs"
                      variant={contextHighlight ? "secondary" : "ghost"}
                      onClick={() => setContextHighlight((v) => !v)}
                    >
                      <LayersIcon />
                      <T>Context</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setQuickSwitcherOpen(true)}>
                      <SearchIcon />
                      <T>Find</T>
                    </Button>
                  </>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                {boardMode !== "compare" ? (
                  <>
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

                {gitBranch || controller.dirtySpecFiles.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab("history");
                      setDrawerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {gitBranch ? (
                      <span dir="ltr" className="inline-flex items-center gap-1 font-mono">
                        <GitBranchIcon className="size-3" />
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

                {boardMode !== "compare" ? (
                  <Button
                    size="icon-xs"
                    variant={drawerOpen ? "secondary" : "ghost"}
                    aria-label={gt`Toggle inspector drawer (])`}
                    disabled={!selectedSection}
                    onClick={() => setDrawerOpen((open) => !open)}
                  >
                    <PanelRightIcon />
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className="min-w-0 flex-1 overflow-hidden">
                {boardMode === "compare" && selectedSection && environmentId && projectId ? (
                  <SakubanCompareView
                    environmentId={environmentId}
                    projectId={projectId}
                    workspace={workspace}
                    files={controller.files}
                    section={selectedSection}
                    threads={effectiveCompareThreads}
                    onOpenThread={handleOpenThread}
                    onProposalApplied={controller.refresh}
                  />
                ) : boardMode === "document" ? (
                  <SakubanDocumentView
                    workspace={workspace}
                    selectedRef={effectiveSelectedRef}
                    editingRef={editingRef}
                    scope={scope}
                    contextHighlight={contextHighlight}
                    saving={controller.saving}
                    onSelectSection={handleSelectSection}
                    onStartEdit={(ref) => setEditingRef(ref)}
                    onCancelEdit={() => setEditingRef(null)}
                    onSaveSection={async (ref, title, body) => {
                      const saved = await controller.saveSection(ref, title, body);
                      if (saved) setEditingRef(null);
                    }}
                    renderSectionMeta={renderCardMeta}
                  />
                ) : (
                  <SakubanColumnsCanvas
                    workspace={workspace}
                    selectedRef={effectiveSelectedRef}
                    editingRef={editingRef}
                    scope={scope}
                    contextHighlight={contextHighlight}
                    saving={controller.saving}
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
                    onUndo={async () => {
                      const ref = await controller.undo();
                      if (ref) handleSelectSection(ref);
                    }}
                    onRedo={async () => {
                      const ref = await controller.redo();
                      if (ref) handleSelectSection(ref);
                    }}
                    onRequestRun={(section) => setLaunchRef(section.ref)}
                    onToggleContextHighlight={() => setContextHighlight((v) => !v)}
                    renderCardMeta={renderCardMeta}
                    renderCardPopover={(section) =>
                      launchRef === section.ref && environmentId && projectId ? (
                        <SakubanLaunchPopover
                          environmentId={environmentId}
                          projectId={projectId}
                          workspace={workspace}
                          section={section}
                          onLaunched={() => setLaunchRef(null)}
                          onOpenComposer={(compiledText) => {
                            void navigator.clipboard.writeText(compiledText);
                            toastManager.add({
                              title: gt`Compiled spec context copied. Paste into the composer to steer.`,
                              type: "info",
                            });
                            setLaunchRef(null);
                            handleCreateNewThread();
                          }}
                          onClose={() => setLaunchRef(null)}
                        />
                      ) : null
                    }
                  />
                )}
              </div>

              {drawerOpen &&
              selectedSection &&
              boardMode !== "compare" &&
              environmentId &&
              projectId ? (
                <GeminiSectionDrawer
                  environmentId={environmentId}
                  projectId={projectId}
                  workspace={workspace}
                  section={selectedSection}
                  scope={scope}
                  contextHighlight={contextHighlight}
                  dirtySpecFiles={controller.dirtySpecFiles}
                  sectionThreads={threadsBySection.get(selectedSection.ref)}
                  activeTab={drawerTab}
                  onTabChange={setDrawerTab}
                  dockedThreadId={dockedThreadId}
                  canDockChat={canDockChat}
                  onClose={() => {
                    setDrawerOpen(false);
                    setDockedThreadId(null);
                  }}
                  onChangeStatus={controller.setStatus}
                  onToggleContextHighlight={() => setContextHighlight((v) => !v)}
                  onRequestRun={() => setLaunchRef(selectedSection.ref)}
                  onSelectThread={handleSelectThreadFromDrawer}
                  onCloseDockedThread={() => setDockedThreadId(null)}
                  onOpenFullThread={handleOpenThread}
                  onCompareThreads={(threadIds) =>
                    handleOpenCompare(selectedSection.ref, threadIds)
                  }
                  onWriteChapter={({ path, content }) => controller.saveRawChapter(path, content)}
                  onDeleteChapter={({ path }) => controller.deleteChapter(path)}
                  onCheckpoint={controller.checkpoint}
                  onRefreshWorkspace={controller.refresh}
                />
              ) : null}
            </div>
          </>
        )}
      </div>

      <GeminiQuickSwitcher
        open={quickSwitcherOpen}
        workspace={workspace}
        onSelect={(ref) => handleSelectSection(ref)}
        onClose={() => setQuickSwitcherOpen(false)}
      />
    </SidebarInset>
  );
}
