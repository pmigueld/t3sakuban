import { useAtomValue } from "@effect/atom-react";
import {
  SpecSaveController,
  findArtifactBacklinks,
  isSpecSessionSaving,
  listSpecArtifactsByKind,
  type SpecSaveResult,
} from "@t3tools/client-runtime/sakuban";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EditorId } from "@t3tools/contracts/editor";
import {
  artifactWikilinkTarget,
  defaultStatechartTemplate,
  parseStatechartConfig,
  statechartNameFromPath,
  type SpecArtifactDescriptor,
  type SpecWorkspace,
  type StatechartDiagnostic,
} from "@t3tools/shared/sakuban";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import {
  Suspense,
  lazy,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { openInEditorMenuLabel } from "../../editorLabels";
import { useOpenInPreferredEditor, usePreferredEditor } from "../../editorPreferences";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useEnvironmentQuery } from "../../state/query";
import { sakubanEnvironment } from "../../state/sakuban";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { joinHostPath } from "../files/filePath";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const LazyStatechartSimulator = lazy(() => import("./SakubanStatechartSimulator"));

const EMPTY_EDITORS: readonly EditorId[] = [];

export interface SakubanStatechartsViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly specDir: string;
  readonly workspace: SpecWorkspace;
  readonly selectedPath: string | null;
  readonly returnToSectionRef?: string | null | undefined;
  readonly canWrite: boolean;
  readonly onSelectPath: (path: string | null) => void;
  readonly onNavigateToSection: (sectionRef: string) => void;
  readonly onWorkspaceMutated: () => void;
  readonly onRegisterFlush?: (flush: (() => Promise<boolean>) | null) => void;
  readonly onRegisterDiscard?: (discard: (() => void) | null) => void;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

function slugifyStatechartName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "machine";
}

function statechartSlugFromPath(path: string): string {
  return path.replace(/^statecharts\//i, "").replace(/\.machine\.json$/i, "");
}

function nextUniqueStatechartPath(
  baseSlug: string,
  existing: ReadonlyArray<SpecArtifactDescriptor>,
): { readonly path: string; readonly slug: string } {
  const taken = new Set(existing.map((artifact) => artifact.path.toLowerCase()));
  let slug = baseSlug;
  let candidate = `statecharts/${slug}.machine.json`;
  let suffix = 2;
  while (taken.has(candidate.toLowerCase())) {
    slug = `${baseSlug}-${suffix}`;
    candidate = `statecharts/${slug}.machine.json`;
    suffix += 1;
  }
  return { path: candidate, slug };
}

function DiagnosticRow({ diagnostic }: { readonly diagnostic: StatechartDiagnostic }) {
  const isError = diagnostic.severity === "error";
  return (
    <div
      className={
        isError
          ? "flex items-start gap-1.5 text-xs text-destructive"
          : "flex items-start gap-1.5 text-xs text-warning"
      }
    >
      {isError ? (
        <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
      ) : (
        <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      )}
      <span className="min-w-0 break-words">
        {diagnostic.statePath ? (
          <span className="mr-1 font-mono font-medium">{diagnostic.statePath}:</span>
        ) : null}
        {diagnostic.message}
      </span>
    </div>
  );
}

interface StatechartEditorPaneProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly specDir: string;
  readonly artifact: SpecArtifactDescriptor;
  readonly canWrite: boolean;
  readonly availableEditors: readonly EditorId[];
  readonly onWorkspaceMutated: () => void;
  readonly onDeleted: () => void;
  readonly onRegisterFlush?: ((flush: (() => Promise<boolean>) | null) => void) | undefined;
  readonly onRegisterDiscard?: ((discard: (() => void) | null) => void) | undefined;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

function StatechartEditorPane({
  environmentId,
  projectId,
  workspaceRoot,
  specDir,
  artifact,
  canWrite,
  availableEditors,
  onWorkspaceMutated,
  onDeleted,
  onRegisterFlush,
  onRegisterDiscard,
  onDirtyChange,
}: StatechartEditorPaneProps) {
  const gt = useGT();
  const messages = useMessages();
  const [preferredEditor] = usePreferredEditor(availableEditors);
  const openInEditorLabel = openInEditorMenuLabel(preferredEditor, messages);
  const openInPreferredEditor = useOpenInPreferredEditor(
    environmentId,
    availableEditors,
    workspaceRoot,
  );
  const writeStatechart = useAtomCommand(sakubanEnvironment.writeStatechart, {
    reportFailure: false,
  });
  const deleteArtifact = useAtomCommand(sakubanEnvironment.deleteArtifact);

  const readQuery = useEnvironmentQuery(
    sakubanEnvironment.readStatechartQuery({
      environmentId,
      input: { projectId, path: artifact.path },
    }),
  );

  const fallbackId = statechartSlugFromPath(artifact.path);
  const displayName = artifact.name || statechartNameFromPath(artifact.path);

  const saveStatechart = useEffectEvent(
    async ({
      path,
      savedHash,
      value,
    }: {
      path: string;
      savedHash: string | null;
      value: string;
    }): Promise<SpecSaveResult<string>> => {
      const parsed = parseStatechartConfig(value, fallbackId);
      if (!parsed.ok) {
        return { type: "SAVE_ERROR", message: parsed.error };
      }
      const result = await writeStatechart({
        environmentId,
        input: {
          projectId,
          path,
          content: value,
          baseHash: savedHash,
        },
      });
      if (AsyncResult.isFailure(result)) {
        const error = Cause.squash(result.cause);
        return {
          type: "SAVE_ERROR",
          message: error instanceof Error ? error.message : gt`Failed to save statechart.`,
        };
      }
      const payload = result.value;
      if (payload.status === "conflict") {
        return {
          type: "SAVE_CONFLICT",
          message: gt`This statechart changed on disk.`,
          remoteHash: payload.current?.hash ?? null,
          remoteValue: payload.currentContent ?? "",
        };
      }
      onWorkspaceMutated();
      readQuery.refresh();
      return {
        type: "SAVE_OK",
        savedHash: payload.artifact.hash,
        savedValue: payload.content,
      };
    },
  );

  const [controller] = useState(
    () =>
      new SpecSaveController<string>({
        path: artifact.path,
        savedHash: readQuery.data?.artifact.hash ?? null,
        savedValue: readQuery.data?.content ?? "",
        debounceMs: 800,
        save: (input) => saveStatechart(input),
      }),
  );

  const session = useSyncExternalStore(controller.subscribe, controller.getState);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pause pending autosave timers when unmounting or under StrictMode
  useEffect(() => {
    return () => {
      controller.pause();
    };
  }, [controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify parent when unsaved statechart edits exist
  useEffect(() => {
    onDirtyChange?.(session.kind !== "clean");
  }, [onDirtyChange, session.kind]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear dirty flag when unmounting editor pane
  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize remote file reads into the save controller
  useEffect(() => {
    if (!readQuery.data) return;
    controller.dispatch({
      type: "REMOTE_SYNC",
      hash: readQuery.data.artifact.hash,
      value: readQuery.data.content,
    });
  }, [controller, readQuery.data]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register flush and discard callbacks with parent for tab switches and run launches
  useEffect(() => {
    onRegisterFlush?.(() => controller.flush());
    onRegisterDiscard?.(() => controller.dispatch({ type: "DISCARD" }));
    return () => {
      onRegisterFlush?.(null);
      onRegisterDiscard?.(null);
    };
  }, [controller, onRegisterFlush, onRegisterDiscard]);

  const [isDeleting, setIsDeleting] = useState(false);

  const draftText = session.draftValue;
  const parsed = parseStatechartConfig(draftText, fallbackId);
  const isSaving = isSpecSessionSaving(session);

  const handleFormat = () => {
    if (!canWrite) return;
    try {
      const formatted = JSON.stringify(JSON.parse(draftText), null, 2);
      controller.edit(formatted);
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Cannot format invalid JSON`,
      });
    }
  };

  const handleSave = () => {
    if (!canWrite) return;
    if (!parsed.ok) {
      toastManager.add({
        type: "error",
        title: gt`Fix JSON errors before saving`,
        description: parsed.error,
      });
      return;
    }
    void controller.flush();
  };

  const handleOpenInEditor = async () => {
    const fullPath = joinHostPath(joinHostPath(workspaceRoot, specDir), artifact.path);
    const result = await openInPreferredEditor(fullPath, { exactPath: true });
    if (AsyncResult.isFailure(result)) {
      const error = Cause.squash(result.cause);
      toastManager.add({
        type: "error",
        title: gt`Could not open editor`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleDelete = async () => {
    if (!canWrite || isDeleting) return;
    const confirmed = await (requestConfirmDialog(
      gt`Delete statechart "${displayName}" (${artifact.path})?`,
      { variant: "destructive" },
    ) ?? Promise.resolve(true));
    if (!confirmed) return;

    setIsDeleting(true);
    const result = await deleteArtifact({
      environmentId,
      input: {
        projectId,
        path: artifact.path,
        baseHash: session.savedHash ?? artifact.hash,
      },
    });
    setIsDeleting(false);
    if (AsyncResult.isSuccess(result) && result.value.status === "ok") {
      controller.dispatch({ type: "DISCARD" });
      onDirtyChange?.(false);
      onDeleted();
      onWorkspaceMutated();
    } else if (AsyncResult.isSuccess(result) && result.value.status === "conflict") {
      toastManager.add({
        type: "error",
        title: gt`Statechart changed on disk`,
        description: gt`Reload before deleting.`,
      });
      readQuery.refresh();
    }
  };

  const handleKeepLocal = () => {
    if (!canWrite || session.kind !== "conflict") return;
    if (!parsed.ok) {
      toastManager.add({
        type: "error",
        title: gt`Fix JSON errors before saving`,
        description: parsed.error,
      });
      return;
    }
    controller.rebaseSavedHash(session.remoteHash);
    void controller.flush();
  };

  const renderStatusBadge = () => {
    if (session.kind === "conflict") {
      return (
        <Badge variant="error" size="sm">
          <T>Conflict</T>
        </Badge>
      );
    }
    if (!parsed.ok && (readQuery.data !== null || draftText.length > 0)) {
      return (
        <Badge variant="error" size="sm">
          <T>Invalid JSON</T>
        </Badge>
      );
    }
    if (isSaving) {
      return (
        <Badge variant="info" size="sm">
          <T>Saving…</T>
        </Badge>
      );
    }
    if (session.kind === "dirty") {
      return (
        <Badge variant="warning" size="sm">
          <T>Unsaved</T>
        </Badge>
      );
    }
    return (
      <Badge variant="success" size="sm">
        <T>Saved</T>
      </Badge>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranchIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold">{displayName}</h2>
              {renderStatusBadge()}
            </div>
            <p className="m-0 truncate font-mono text-2xs text-muted-foreground">
              {specDir}/{artifact.path}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canWrite ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!parsed.ok}
                onClick={handleFormat}
              >
                <Code2Icon className="size-3.5" />
                <T>Format</T>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!parsed.ok || isSaving || session.kind === "clean"}
                onClick={handleSave}
              >
                <SaveIcon className="size-3.5" />
                <T>Save</T>
              </Button>
            </>
          ) : null}

          {availableEditors.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void handleOpenInEditor()}
            >
              <ExternalLinkIcon className="size-3.5" />
              {openInEditorLabel}
            </Button>
          ) : null}

          {canWrite ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={isDeleting}
              onClick={() => void handleDelete()}
              aria-label={gt`Delete statechart`}
            >
              <Trash2Icon className="size-3.5 text-destructive" />
            </Button>
          ) : null}
        </div>
      </div>

      {session.kind === "conflict" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-xs text-destructive"
        >
          <span>{session.conflictMessage}</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => controller.dispatch({ type: "ACCEPT_REMOTE" })}
            >
              <T>Reload from disk</T>
            </Button>
            {canWrite ? (
              <Button
                type="button"
                variant="destructive"
                size="xs"
                disabled={isSaving || !parsed.ok}
                onClick={handleKeepLocal}
              >
                <T>Keep local</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {readQuery.error && readQuery.data === null ? (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-destructive">
          <T>
            Failed to load statechart: <Var>{readQuery.error}</Var>
          </T>
        </div>
      ) : readQuery.isPending && readQuery.data === null ? (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          <T>Loading statechart…</T>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border/60 overflow-hidden lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <div className="flex min-h-0 flex-col overflow-hidden">
            <textarea
              value={draftText}
              readOnly={!canWrite}
              spellCheck={false}
              aria-label={gt`Statechart JSON source`}
              onChange={(event) => {
                if (!canWrite) return;
                controller.edit(event.target.value);
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                  event.preventDefault();
                  handleSave();
                }
              }}
              className="min-h-0 flex-1 resize-none bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
            />

            <div className="flex flex-col gap-1.5 border-t border-border/60 bg-muted/20 px-4 py-2.5">
              {!parsed.ok ? (
                <div role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
                  <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{parsed.error}</span>
                </div>
              ) : parsed.diagnostics.length > 0 ? (
                <div className="flex max-h-28 flex-col gap-1 overflow-auto">
                  {parsed.diagnostics.map((diagnostic) => (
                    <DiagnosticRow
                      key={`${diagnostic.severity}:${diagnostic.statePath ?? ""}:${diagnostic.message}`}
                      diagnostic={diagnostic}
                    />
                  ))}
                </div>
              ) : null}

              {session.kind === "dirty" && session.errorMessage && parsed.ok ? (
                <div role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
                  <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{session.errorMessage}</span>
                </div>
              ) : null}

              <p className="m-0 text-2xs text-muted-foreground">
                <T>
                  Guards and actions stay declarative strings here and bind in code via{" "}
                  <code className="font-mono">
                    createMachine(chart).provide(&#123; guards, actions &#125;)
                  </code>
                  .
                </T>
              </p>
            </div>
          </div>

          <div className="min-h-0 overflow-auto p-4">
            {parsed.ok ? (
              <Suspense
                fallback={
                  <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
                    <T>Loading simulator…</T>
                  </div>
                }
              >
                <LazyStatechartSimulator
                  config={parsed.config}
                  guards={parsed.guards}
                  actions={parsed.actions}
                />
              </Suspense>
            ) : (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive"
              >
                <p className="m-0 font-medium">
                  <T>Invalid statechart JSON</T>
                </p>
                <p className="mt-1 mb-0 font-mono text-2xs">{parsed.error}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SakubanStatechartsView({
  environmentId,
  projectId,
  workspaceRoot,
  specDir,
  workspace,
  selectedPath,
  returnToSectionRef,
  canWrite,
  onSelectPath,
  onNavigateToSection,
  onWorkspaceMutated,
  onRegisterFlush,
  onRegisterDiscard,
  onDirtyChange,
}: SakubanStatechartsViewProps) {
  const gt = useGT();
  const availableEditors =
    useAtomValue(
      serverEnvironment.configValueAtom(environmentId),
      (config) => config?.availableEditors,
    ) ?? EMPTY_EDITORS;
  const writeStatechart = useAtomCommand(sakubanEnvironment.writeStatechart);
  const paneFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  const paneDiscardRef = useRef<(() => void) | null>(null);
  const registerPaneFlush = useStableCallback((flush: (() => Promise<boolean>) | null) => {
    paneFlushRef.current = flush;
    onRegisterFlush?.(flush);
  });
  const registerPaneDiscard = useStableCallback((discard: (() => void) | null) => {
    paneDiscardRef.current = discard;
    onRegisterDiscard?.(discard);
  });

  const allStatecharts = listSpecArtifactsByKind(workspace, "statechart");
  const scope = JSON.stringify([environmentId, projectId, workspaceRoot, specDir]);
  const [dismissed, setDismissed] = useState<{
    readonly scope: string;
    readonly path: string;
  } | null>(null);
  if (
    dismissed !== null &&
    (dismissed.scope !== scope || !allStatecharts.some((item) => item.path === dismissed.path))
  ) {
    setDismissed(null);
  }
  const statecharts =
    dismissed?.scope === scope
      ? allStatecharts.filter((item) => item.path !== dismissed.path)
      : allStatecharts;
  const effectiveSelectedPath =
    dismissed?.scope === scope && selectedPath === dismissed.path ? null : selectedPath;
  const [pinned, setPinned] = useState<{
    readonly scope: string;
    readonly path: string | null;
  } | null>(() => {
    const initial = effectiveSelectedPath ?? statecharts[0]?.path ?? null;
    return initial ? { scope, path: initial } : null;
  });
  if (
    effectiveSelectedPath === null &&
    (pinned === null || pinned.scope !== scope) &&
    statecharts[0]
  ) {
    setPinned({ scope, path: statecharts[0].path });
  }
  const activePath =
    effectiveSelectedPath ??
    (pinned?.scope === scope ? pinned.path : (statecharts[0]?.path ?? null));
  const activeArtifact: SpecArtifactDescriptor | null = activePath
    ? (statecharts.find((artifact) => artifact.path === activePath) ?? {
        kind: "statechart",
        path: activePath,
        name: statechartNameFromPath(activePath),
        hash: "",
        contextHash: "",
        summaryText: "",
        sizeBytes: 0,
        mtimeMs: 0,
      })
    : null;

  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [isSubmittingCreate, setIsSubmittingCreate] = useState(false);
  const [copiedWikilink, setCopiedWikilink] = useState(false);

  const backlinks = activePath ? findArtifactBacklinks(workspace, "statechart", activePath) : [];

  const selectPath = (nextPath: string | null, deletedPath?: string) => {
    if (deletedPath) {
      setDismissed({ scope, path: deletedPath });
    } else if (nextPath && dismissed?.scope === scope && dismissed.path === nextPath) {
      setDismissed(null);
    }
    setPinned({ scope, path: nextPath });
    onSelectPath(nextPath);
  };

  const flushOrConfirmDiscard = async (): Promise<boolean> => {
    const ok = paneFlushRef.current ? await paneFlushRef.current() : true;
    if (ok) {
      onDirtyChange?.(false);
      return true;
    }
    const discard =
      (await requestConfirmDialog(gt`Discard unsaved changes? Your changes could not be saved.`, {
        variant: "destructive",
      })) ?? false;
    if (discard) {
      paneDiscardRef.current?.();
      onDirtyChange?.(false);
    }
    return discard;
  };

  const handleSelectStatechart = async (nextPath: string) => {
    if (nextPath === activePath) return;
    if (!(await flushOrConfirmDiscard())) return;
    selectPath(nextPath);
  };

  const handleCreateSubmit = async () => {
    if (!canWrite || isSubmittingCreate) return;
    if (!(await flushOrConfirmDiscard())) return;
    const baseSlug = slugifyStatechartName(newName || "machine");
    const { path, slug } = nextUniqueStatechartPath(baseSlug, statecharts);
    const content = defaultStatechartTemplate(slug);
    setIsSubmittingCreate(true);
    const result = await writeStatechart({
      environmentId,
      input: {
        projectId,
        path,
        content,
        baseHash: null,
      },
    });
    setIsSubmittingCreate(false);
    if (AsyncResult.isSuccess(result) && result.value.status === "ok") {
      setIsCreating(false);
      setNewName("");
      selectPath(path);
      onWorkspaceMutated();
    }
  };

  const handleCopyWikilink = () => {
    if (!activeArtifact) return;
    const target = artifactWikilinkTarget(workspace, activeArtifact);
    const name = activeArtifact.name || statechartNameFromPath(activeArtifact.path);
    const wikilink = `[[${target}|${name}]]`;
    void navigator.clipboard.writeText(wikilink).then(() => {
      setCopiedWikilink(true);
      setTimeout(() => setCopiedWikilink(false), 1500);
    });
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border/60 bg-background">
        {returnToSectionRef ? (
          <div className="border-b border-border/60 p-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="w-full justify-start"
              onClick={() => onNavigateToSection(returnToSectionRef)}
            >
              <ArrowLeftIcon className="size-3.5" />
              <T>Back to card</T>
            </Button>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold">
              <T>Statecharts</T>
            </span>
            <Badge variant="secondary" size="sm">
              {statecharts.length}
            </Badge>
          </div>
          {canWrite ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setIsCreating((prev) => !prev);
                setNewName("");
              }}
            >
              <PlusIcon className="size-3" />
              <T>New</T>
            </Button>
          ) : null}
        </div>

        {isCreating && canWrite ? (
          <form
            className="flex flex-col gap-1.5 border-b border-border/60 bg-muted/30 p-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateSubmit();
            }}
          >
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={gt`e.g. checkout`}
              aria-label={gt`New statechart name`}
              className="w-full rounded-sm border border-border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
            />
            <div className="flex items-center justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setIsCreating(false);
                  setNewName("");
                }}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="xs" disabled={isSubmittingCreate}>
                <T>Create</T>
              </Button>
            </div>
          </form>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {statecharts.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              <T>No statecharts yet.</T>
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {statecharts.map((artifact) => {
                const isSelected = artifact.path === activePath;
                const label = artifact.name || statechartNameFromPath(artifact.path);
                return (
                  <li key={artifact.path}>
                    <button
                      type="button"
                      onClick={() => void handleSelectStatechart(artifact.path)}
                      className={
                        isSelected
                          ? "flex w-full items-center gap-2 rounded-sm bg-accent px-2.5 py-1.5 text-left text-xs font-medium text-accent-foreground"
                          : "flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      }
                    >
                      <GitBranchIcon className="size-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {activeArtifact ? (
          <div className="flex flex-col gap-2 border-t border-border/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-2xs font-medium text-muted-foreground">
                <T>Referenced by</T>
              </span>
              <Button type="button" variant="outline" size="xs" onClick={handleCopyWikilink}>
                {copiedWikilink ? (
                  <>
                    <CheckIcon className="size-3" />
                    <T>Copied</T>
                  </>
                ) : (
                  <>
                    <CopyIcon className="size-3" />
                    <T>Copy wikilink</T>
                  </>
                )}
              </Button>
            </div>
            {backlinks.length === 0 ? (
              <p className="m-0 text-2xs text-muted-foreground">
                <T>Not referenced in any section yet.</T>
              </p>
            ) : (
              <ul className="m-0 flex max-h-32 list-none flex-col gap-1 overflow-auto p-0">
                {backlinks.map((section) => (
                  <li key={section.ref}>
                    <button
                      type="button"
                      onClick={() => onNavigateToSection(section.ref)}
                      className="w-full truncate rounded-sm px-1.5 py-1 text-left text-xs text-foreground hover:bg-accent"
                    >
                      {section.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </aside>

      {activeArtifact ? (
        <StatechartEditorPane
          key={`${environmentId}:${projectId}:${activeArtifact.path}`}
          environmentId={environmentId}
          projectId={projectId}
          workspaceRoot={workspaceRoot}
          specDir={specDir}
          artifact={activeArtifact}
          canWrite={canWrite}
          availableEditors={availableEditors}
          onWorkspaceMutated={onWorkspaceMutated}
          onDeleted={() =>
            selectPath(
              statecharts.find((item) => item.path !== activeArtifact.path)?.path ?? null,
              activeArtifact.path,
            )
          }
          onRegisterFlush={registerPaneFlush}
          onRegisterDiscard={registerPaneDiscard}
          onDirtyChange={onDirtyChange}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <GitBranchIcon className="size-8 text-muted-foreground/60" />
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-sm font-semibold">
              <T>No statecharts yet</T>
            </h2>
            <p className="m-0 max-w-sm text-xs text-muted-foreground">
              <T>
                Model declarative XState v5 statecharts alongside your specs, inspect live
                transitions, and bind guards and actions in code.
              </T>
            </p>
          </div>
          {canWrite ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setIsCreating(true);
                setNewName("");
              }}
            >
              <PlusIcon className="size-3.5" />
              <T>New statechart</T>
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
