import { useAtomValue } from "@effect/atom-react";
import {
  buildProjectOverviewModel,
  indexThreadsBySection,
  resolveProjectCheckouts,
} from "@t3tools/client-runtime/sakuban";
import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { getSection, type RunScope, type Section } from "@t3tools/shared/sakuban";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { T, Var, useGT } from "gt-react";
import {
  Columns3Icon,
  FileTextIcon,
  GitCompareIcon,
  LayersIcon,
  PlayIcon,
  Redo2Icon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { useState } from "react";

import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { isElectron } from "~/env";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects } from "~/state/projects";
import { environmentThreadShells } from "~/state/threads";
import { SakubanCheckoutPicker } from "./SakubanCheckoutPicker";
import { SakubanColumnsCanvas } from "./SakubanColumnsCanvas";
import { SakubanCompareView } from "./SakubanCompareView";
import { SakubanDocumentView } from "./SakubanDocumentView";
import { SakubanEmptySpecCard } from "./SakubanEmptySpecCard";
import { SakubanLaunchPopover } from "./SakubanLaunchPopover";
import { useSakubanWorkspace } from "./useSakubanWorkspace";

type SakubanViewMode = "columns" | "document" | "compare";

const DEFAULT_GROUPING: ProjectGroupingSettings = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
};

export function ProjectOverviewPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { projectKey } = useParams({ from: "/_chat/projects/$projectKey" });
  const search = useSearch({ from: "/_chat/projects/$projectKey" });
  const requestedEnvironmentId = search.env;
  const requestedProjectId = search.project;
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const preferredEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const allThreads = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);

  const resolved = resolveProjectCheckouts({
    projectKey,
    projects,
    groupingSettings: DEFAULT_GROUPING,
    preferredEnvironmentId,
    requestedEnvironmentId,
    requestedProjectId,
  });

  const activeProject = resolved.active;
  const environmentId = activeProject?.environmentId ?? null;
  const projectId = activeProject?.id ?? null;

  const controller = useSakubanWorkspace({ environmentId, projectId });
  const workspace = controller.workspace;

  const [viewMode, setViewMode] = useState<SakubanViewMode>("columns");
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  const [editingRef, setEditingRef] = useState<string | null>(null);
  const [launchRef, setLaunchRef] = useState<string | null>(null);
  const [scope] = useState<RunScope>("slice");
  const [contextHighlight, setContextHighlight] = useState(false);

  const effectiveSelectedRef =
    selectedRef !== null && workspace && getSection(workspace, selectedRef)
      ? selectedRef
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

  const handleOpenThread = (threadId: ThreadId) => {
    if (!environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const handleSelectCheckout = (nextEnv: EnvironmentId, nextProject: ProjectId) => {
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
      search: { ...search, env: nextEnv, project: nextProject },
    });
  };

  const renderCardMeta = (section: Section) => {
    const bucket = threadsBySection.get(section.ref);
    const activeCount = bucket?.active.length ?? 0;
    const attentionCount = bucket?.needsAttention.length ?? 0;
    return (
      <div className="flex items-center gap-1">
        {section.status ? (
          <Badge size="sm" variant="secondary">
            {section.status}
          </Badge>
        ) : null}
        {attentionCount > 0 ? (
          <Badge size="sm" variant="warning">
            {attentionCount}
          </Badge>
        ) : activeCount > 0 ? (
          <Badge size="sm" variant="info">
            {activeCount}
          </Badge>
        ) : null}
      </div>
    );
  };

  const selectedThreads = selectedSection
    ? (threadsBySection.get(selectedSection.ref)?.all ?? [])
    : [];

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col">
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="truncate text-sm font-semibold text-foreground">{resolved.displayName}</h1>
          <SakubanCheckoutPicker
            candidates={resolved.candidates}
            activeEnvironmentId={environmentId}
            activeProjectId={projectId}
            onSelectCheckout={handleSelectCheckout}
          />
          {overview ? (
            <div className="hidden items-center gap-1.5 sm:flex">
              {overview.needsAttention.length > 0 ? (
                <Badge size="sm" variant="warning">
                  <T>
                    <Var>{overview.needsAttention.length}</Var> attention
                  </T>
                </Badge>
              ) : null}
              {overview.working.length > 0 ? (
                <Badge size="sm" variant="info">
                  <T>
                    <Var>{overview.working.length}</Var> working
                  </T>
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant={viewMode === "columns" ? "secondary" : "ghost"}
            onClick={() => setViewMode("columns")}
          >
            <Columns3Icon />
            <T>Columns</T>
          </Button>
          <Button
            size="xs"
            variant={viewMode === "document" ? "secondary" : "ghost"}
            onClick={() => setViewMode("document")}
          >
            <FileTextIcon />
            <T>Document</T>
          </Button>
          <Button
            size="xs"
            variant={viewMode === "compare" ? "secondary" : "ghost"}
            onClick={() => setViewMode("compare")}
            disabled={!selectedSection}
          >
            <GitCompareIcon />
            <T>Compare</T>
          </Button>

          <Button
            size="icon-xs"
            variant={contextHighlight ? "secondary" : "ghost"}
            aria-label={gt`Highlight compiled context (X)`}
            onClick={() => setContextHighlight((v) => !v)}
          >
            <LayersIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Undo (⌘Z)`}
            disabled={!controller.canUndo || controller.saving}
            onClick={() => {
              void controller.undo().then((ref) => {
                if (ref) setSelectedRef(ref);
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
                if (ref) setSelectedRef(ref);
              });
            }}
          >
            <Redo2Icon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Refresh workspace`}
            onClick={controller.refresh}
          >
            <RefreshCwIcon />
          </Button>
          {selectedSection ? (
            <Button
              size="xs"
              variant="default"
              onClick={() =>
                setLaunchRef((prev) => (prev === selectedSection.ref ? null : selectedSection.ref))
              }
            >
              <PlayIcon />
              <T>Run</T>
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="min-h-0 flex-1 overflow-hidden">
        {!activeProject ? (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
            <T>Project not found.</T>
          </div>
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
              if (ref) setSelectedRef(ref);
            }}
          />
        ) : viewMode === "compare" && selectedSection && environmentId && projectId ? (
          <SakubanCompareView
            environmentId={environmentId}
            projectId={projectId}
            workspace={workspace}
            files={controller.files}
            section={selectedSection}
            threads={selectedThreads}
            onOpenThread={handleOpenThread}
            onProposalApplied={controller.refresh}
          />
        ) : viewMode === "document" ? (
          <SakubanDocumentView
            workspace={workspace}
            selectedRef={effectiveSelectedRef}
            editingRef={editingRef}
            scope={scope}
            contextHighlight={contextHighlight}
            saving={controller.saving}
            onSelectSection={(ref) => setSelectedRef(ref)}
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
            onSelectSection={(ref) => setSelectedRef(ref)}
            onStartEdit={(ref) => setEditingRef(ref)}
            onCancelEdit={() => setEditingRef(null)}
            onSaveSection={async (ref, title, body) => {
              const saved = await controller.saveSection(ref, title, body);
              if (saved) setEditingRef(null);
            }}
            onAddSibling={async (ref, position) => {
              const created = await controller.addSiblingSection(ref, position);
              if (created) {
                setSelectedRef(created);
                setEditingRef(created);
              }
            }}
            onAddChild={async (ref) => {
              const created = await controller.addChildSection(ref);
              if (created) {
                setSelectedRef(created);
                setEditingRef(created);
              }
            }}
            onAddFirstSection={async (chapterKey) => {
              const created = await controller.addFirstSection(chapterKey);
              if (created) {
                setSelectedRef(created);
                setEditingRef(created);
              }
            }}
            onMoveSibling={(ref, dir) => controller.moveSectionSibling(ref, dir)}
            onRelocateCard={async (fromRef, targetRef, placement) => {
              const moved = await controller.relocateCard(fromRef, targetRef, placement);
              if (moved) setSelectedRef(moved);
            }}
            onUndo={async () => {
              const ref = await controller.undo();
              if (ref) setSelectedRef(ref);
            }}
            onRedo={async () => {
              const ref = await controller.redo();
              if (ref) setSelectedRef(ref);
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
                  onClose={() => setLaunchRef(null)}
                />
              ) : null
            }
          />
        )}
      </div>
    </SidebarInset>
  );
}
