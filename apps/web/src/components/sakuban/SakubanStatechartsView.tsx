import { useAtomValue } from "@effect/atom-react";
import { uniformLineEndings, type FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import {
  SpecSaveController,
  findArtifactBacklinks,
  isSpecSessionSaving,
  listSpecArtifactsByKind,
  type SpecSaveResult,
} from "@t3tools/client-runtime/sakuban";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EditorId } from "@t3tools/contracts/editor";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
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
  Code2Icon,
  ExternalLinkIcon,
  GitForkIcon,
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
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTheme } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useEnvironmentQuery } from "../../state/query";
import { sakubanEnvironment } from "../../state/sakuban";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "../files/useEditableAfterHighlight";
import { joinHostPath } from "../files/filePath";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  SakubanArtifactConflictBanner,
  SakubanArtifactEmpty,
  SakubanArtifactHeader,
  SakubanArtifactLoading,
  SakubanArtifactRail,
  SakubanSaveShortcutKbd,
  type SakubanArtifactSaveStatus,
} from "./SakubanArtifactShell";
import { SakubanInlineAlert } from "./SakubanAuxPanel";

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
  readonly railOpen?: boolean | undefined;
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
          : "flex items-start gap-1.5 text-xs text-warning-foreground"
      }
    >
      {isError ? (
        <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
      ) : (
        <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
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

const createStatechartEditor: EditorFactory<undefined, undefined> = (
  editorType,
  options,
  editStateKey,
) => new Editor(editorType, options, editStateKey);

function statechartFileOf(cacheScope: string, path: string, contents: string): FileContents {
  return {
    name: path,
    lang: "json",
    contents,
    cacheKey: `sakuban-statechart:${cacheScope}:${path}:${fileContentRevision(contents)}`,
  };
}

export function StatechartCodeEditor({
  cacheScope,
  path,
  value,
  readOnly,
  onChange,
}: {
  readonly cacheScope: string;
  readonly path: string;
  readonly value: string;
  readonly readOnly: boolean;
  readonly onChange: (next: string) => void;
}) {
  const { resolvedTheme } = useTheme();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const [shown, setShown] = useState<FileContents>(() => statechartFileOf(cacheScope, path, value));
  const [edited, setEdited] = useState<string | null>(null);
  const expectedCacheKey = statechartFileOf(cacheScope, path, value).cacheKey;
  // Promote in-flight edits into `shown` before Pierre detaches on readOnly, and resync whenever
  // external `value`, `path`, or `cacheScope` changes so detaching never reverts to an old baseline.
  if (
    value !== (edited ?? shown.contents) ||
    (readOnly && edited !== null) ||
    (edited === null && shown.cacheKey !== expectedCacheKey)
  ) {
    setShown(statechartFileOf(cacheScope, path, value));
    setEdited(null);
  }
  const editorBaseline = uniformLineEndings(shown.contents);
  const { ready: editable, onPostRender } = useEditableAfterHighlight(shown);

  return (
    <EditProvider createEditor={createStatechartEditor}>
      <Virtualizer
        className="min-h-0 flex-1 overflow-auto"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        <File
          file={shown}
          edit={editable && !readOnly}
          onEditChange={({ file, editor }) => {
            const atBaseline = file.contents === editorBaseline;
            if (edited === null && atBaseline) {
              // Undo after a reload or format must not autosave the previous text.
              editor.getEditState()?.document?.clearHistory();
              return;
            }
            const nextContents = atBaseline ? shown.contents : file.contents;
            if (nextContents === (edited ?? shown.contents)) return;
            setEdited(nextContents);
            onChange(nextContents);
          }}
          options={{
            disableFileHeader: true,
            overflow: "scroll",
            theme: diffThemeName,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            themeType: resolvedTheme,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
          className="min-h-full"
        />
      </Virtualizer>
    </EditProvider>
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
  readonly backToCard?:
    | {
        readonly onNavigate: () => void;
      }
    | undefined;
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
  backToCard,
  onWorkspaceMutated,
  onDeleted,
  onRegisterFlush,
  onRegisterDiscard,
  onDirtyChange,
}: StatechartEditorPaneProps) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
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

  const handleSaveShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !(event.metaKey || event.ctrlKey) ||
      event.shiftKey ||
      event.altKey ||
      event.key.toLowerCase() !== "s"
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // Before the first read the draft is an empty placeholder, not invalid JSON to report.
    if (readQuery.data === null && draftText.length === 0) return;
    handleSave();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- intercept browser Save anywhere in the window while the editor is mounted
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleSaveShortcut(event);
    ownerWindow.addEventListener("keydown", onKeyDown, true);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown, true);
  }, [ownerWindow]);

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
    ) ?? Promise.resolve(false));
    if (!confirmed) return;

    controller.pause();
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

  let saveStatus: SakubanArtifactSaveStatus;
  if (readQuery.error && readQuery.data === null) saveStatus = "error";
  else if (readQuery.isPending && readQuery.data === null) saveStatus = "loading";
  else if (session.kind === "conflict") saveStatus = "conflict";
  else if (!parsed.ok && (readQuery.data !== null || draftText.length > 0)) saveStatus = "invalid";
  else if (isSaving) saveStatus = "saving";
  else if (session.kind === "dirty") saveStatus = "dirty";
  else saveStatus = "clean";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @container">
      <SakubanArtifactHeader
        icon={<GitForkIcon />}
        title={displayName}
        displayPath={`${specDir}/${artifact.path}`}
        status={saveStatus}
        backToCard={
          backToCard
            ? {
                onNavigate: backToCard.onNavigate,
                disabled: isDeleting,
              }
            : undefined
        }
        actions={
          <>
            {canWrite ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!parsed.ok}
                  onClick={handleFormat}
                >
                  <Code2Icon />
                  <T>Format</T>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!parsed.ok || isSaving || session.kind !== "dirty"}
                  onClick={handleSave}
                >
                  <SaveIcon />
                  <T>Save</T>
                  <SakubanSaveShortcutKbd />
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
                <ExternalLinkIcon />
                {openInEditorLabel}
              </Button>
            ) : null}
            {canWrite ? (
              <SharedTooltipTrigger
                label={gt`Delete statechart`}
                render={
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    size="icon-xs"
                    aria-label={gt`Delete statechart`}
                    disabled={isDeleting}
                    onClick={() => void handleDelete()}
                  >
                    <Trash2Icon />
                  </Button>
                }
              />
            ) : null}
          </>
        }
      />

      {session.kind === "conflict" ? (
        <SakubanArtifactConflictBanner
          message={session.conflictMessage}
          canWrite={canWrite}
          overwriteDisabled={isSaving || !parsed.ok}
          onReload={() => controller.dispatch({ type: "ACCEPT_REMOTE" })}
          onOverwrite={handleKeepLocal}
        />
      ) : null}

      {readQuery.error && readQuery.data === null ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <SakubanInlineAlert
            variant="error"
            message={
              <T>
                Failed to load statechart: <Var>{readQuery.error}</Var>
              </T>
            }
            onRetry={() => readQuery.refresh()}
          />
        </div>
      ) : readQuery.isPending && readQuery.data === null ? (
        <SakubanArtifactLoading label={gt`Loading statechart…`} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 divide-y divide-border/60 overflow-hidden @[48rem]:grid-cols-2 @[48rem]:grid-rows-1 @[48rem]:divide-x @[48rem]:divide-y-0">
          <div className="flex min-h-0 flex-col overflow-hidden">
            <DiffWorkerPoolProvider>
              <div
                role="region"
                className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
                aria-label={gt`Statechart JSON source`}
              >
                <StatechartCodeEditor
                  cacheScope={`${environmentId}:${projectId}:${specDir}`}
                  path={artifact.path}
                  value={draftText}
                  readOnly={!canWrite || isDeleting}
                  onChange={(next) => controller.edit(next)}
                />
              </div>
            </DiffWorkerPoolProvider>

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
              <Suspense fallback={<SakubanArtifactLoading label={gt`Loading simulator…`} />}>
                <LazyStatechartSimulator
                  config={parsed.config}
                  guards={parsed.guards}
                  actions={parsed.actions}
                />
              </Suspense>
            ) : (
              <SakubanInlineAlert
                variant="error"
                title={<T>Invalid statechart JSON</T>}
                message={
                  <span dir="ltr" className="font-mono text-2xs">
                    {parsed.error}
                  </span>
                }
              />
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
  railOpen = true,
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
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    onError: () => {
      toastManager.add({ type: "error", title: gt`Could not copy wikilink` });
    },
  });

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

  const startCreating = () => {
    setIsCreating(true);
    setNewName("");
  };

  const cancelCreating = () => {
    setIsCreating(false);
    setNewName("");
  };

  const handleCopyWikilink = () => {
    if (!activeArtifact) return;
    const target = artifactWikilinkTarget(workspace, activeArtifact);
    const name = activeArtifact.name || statechartNameFromPath(activeArtifact.path);
    const wikilink = `[[${target}|${name}]]`;
    copyToClipboard(wikilink);
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <SakubanArtifactRail
        // The empty state's "New statechart" button needs the rail's name form even when collapsed.
        open={railOpen || (isCreating && activeArtifact === null)}
        ariaLabel={gt`Statecharts`}
        resizeLabel={gt`Resize statecharts panel`}
        title={gt`Statecharts`}
        count={statecharts.length}
        returnToSectionRef={returnToSectionRef ?? null}
        onNavigateToSection={onNavigateToSection}
        canWrite={canWrite}
        isCreating={isCreating}
        onToggleCreating={isCreating ? cancelCreating : startCreating}
        createPlaceholder={gt`e.g. checkout`}
        createAriaLabel={gt`New statechart name`}
        createValue={newName}
        onCreateValueChange={setNewName}
        onCreateSubmit={() => void handleCreateSubmit()}
        onCreateCancel={cancelCreating}
        createSubmitting={isSubmittingCreate}
        items={statecharts.map((artifact) => ({
          path: artifact.path,
          label: artifact.name || statechartNameFromPath(artifact.path),
        }))}
        itemIcon={<GitForkIcon />}
        activePath={activePath}
        onSelectPath={(nextPath) => void handleSelectStatechart(nextPath)}
        emptyListMessage={gt`No statecharts yet.`}
        activeArtifactSelected={Boolean(activeArtifact)}
        backlinks={backlinks}
        onCopyWikilink={handleCopyWikilink}
        copiedWikilink={isCopied}
      />

      {activeArtifact ? (
        <StatechartEditorPane
          key={`${environmentId}:${projectId}:${specDir}:${activeArtifact.path}`}
          environmentId={environmentId}
          projectId={projectId}
          workspaceRoot={workspaceRoot}
          specDir={specDir}
          artifact={activeArtifact}
          canWrite={canWrite}
          availableEditors={availableEditors}
          backToCard={
            !railOpen && returnToSectionRef
              ? { onNavigate: () => onNavigateToSection(returnToSectionRef) }
              : undefined
          }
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
        <SakubanArtifactEmpty
          icon={<GitForkIcon />}
          title={gt`No statecharts yet`}
          description={gt`Model declarative XState v5 statecharts alongside your specs, inspect live transitions, and bind guards and actions in code.`}
          action={
            canWrite ? (
              <Button type="button" size="sm" onClick={startCreating}>
                <PlusIcon />
                <T>New statechart</T>
              </Button>
            ) : null
          }
        />
      )}
    </div>
  );
}
