import { useAtomValue } from "@effect/atom-react";
import {
  findArtifactBacklinks,
  isSpecSessionSaving,
  listSpecArtifactsByKind,
  SpecSaveController,
} from "@t3tools/client-runtime/sakuban";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  artifactWikilinkTarget,
  diagramNameFromPath,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, useGT, useMessages } from "gt-react";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  createRef,
  useState,
  useSyncExternalStore,
} from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { joinHostPath } from "~/components/files/filePath";
import { useFileUrl } from "~/components/files/useFileUrl";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { openInEditorMenuLabel } from "~/editorLabels";
import { useOpenInPreferredEditor, usePreferredEditor } from "~/editorPreferences";
import { useTheme } from "~/hooks/useTheme";
import { attachmentEnvironment } from "~/state/attachments";
import { sakubanEnvironment } from "~/state/sakuban";
import { environmentServerConfigsAtom } from "~/state/server";
import { readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import type { SakubanExcalidrawCanvasHandle } from "./SakubanExcalidrawCanvas";

const LazyExcalidrawCanvas = lazy(() => import("./SakubanExcalidrawCanvas"));

function slugifyDiagramName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "untitled";
}

function nextUniqueDiagramPath(
  baseSlug: string,
  existing: ReturnType<typeof listSpecArtifactsByKind>,
  currentPath: string | null,
): string {
  const used = new Set([
    ...existing.map((item) => item.path.toLowerCase()),
    ...(currentPath ? [currentPath.toLowerCase()] : []),
  ]);
  let candidate = `diagrams/${baseSlug}.excalidraw.png`;
  for (let i = 2; used.has(candidate.toLowerCase()); i += 1) {
    candidate = `diagrams/${baseSlug}-${i}.excalidraw.png`;
  }
  return candidate;
}

export interface SakubanDiagramsViewProps {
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

export function SakubanDiagramsView(props: SakubanDiagramsViewProps) {
  const allDiagrams = listSpecArtifactsByKind(props.workspace, "diagram");
  const scope = JSON.stringify([
    props.environmentId,
    props.projectId,
    props.workspaceRoot,
    props.specDir,
  ]);
  const [dismissed, setDismissed] = useState<{
    readonly scope: string;
    readonly path: string;
    readonly hash: string | null;
  } | null>(null);
  if (
    dismissed !== null &&
    (dismissed.scope !== scope ||
      !allDiagrams.some((item) => item.path === dismissed.path && item.hash === dismissed.hash))
  ) {
    setDismissed(null);
  }
  const diagrams =
    dismissed?.scope === scope
      ? allDiagrams.filter(
          (item) => !(item.path === dismissed.path && item.hash === dismissed.hash),
        )
      : allDiagrams;
  const [pinned, setPinned] = useState<{
    readonly scope: string;
    readonly path: string | null;
  } | null>(() => {
    const initial = props.selectedPath ?? diagrams[0]?.path ?? null;
    return initial ? { scope, path: initial } : null;
  });
  const effectiveSelectedPath =
    dismissed?.scope === scope &&
    props.selectedPath === dismissed.path &&
    pinned?.path !== props.selectedPath
      ? null
      : props.selectedPath;
  if (
    effectiveSelectedPath === null &&
    (pinned === null || pinned.scope !== scope) &&
    diagrams[0]
  ) {
    setPinned({ scope, path: diagrams[0].path });
  }
  const path =
    effectiveSelectedPath ?? (pinned?.scope === scope ? pinned.path : (diagrams[0]?.path ?? null));
  const handleSelectPath = (
    nextPath: string | null,
    deleted?: { readonly path: string; readonly hash: string | null },
  ) => {
    if (deleted) {
      setDismissed({ scope, path: deleted.path, hash: deleted.hash });
    }
    setPinned({ scope, path: nextPath });
    props.onSelectPath(nextPath);
  };
  return (
    <DiagramSession
      key={JSON.stringify([
        props.environmentId,
        props.projectId,
        props.workspaceRoot,
        props.specDir,
        path,
      ])}
      {...props}
      onSelectPath={handleSelectPath}
      diagrams={diagrams}
      path={path}
    />
  );
}

function DiagramSession({
  environmentId,
  projectId,
  workspaceRoot,
  specDir,
  workspace,
  path,
  diagrams,
  returnToSectionRef,
  canWrite,
  onSelectPath,
  onNavigateToSection,
  onWorkspaceMutated,
  onRegisterFlush,
  onRegisterDiscard,
  onDirtyChange,
}: Omit<SakubanDiagramsViewProps, "onSelectPath"> & {
  onSelectPath: (
    path: string | null,
    deleted?: { readonly path: string; readonly hash: string | null },
  ) => void;
  path: string | null;
  diagrams: ReturnType<typeof listSpecArtifactsByKind>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const editors =
    useAtomValue(
      environmentServerConfigsAtom,
      (configs) => configs.get(environmentId)?.availableEditors,
    ) ?? [];
  const [preferred] = usePreferredEditor(editors);
  const openEditor = useOpenInPreferredEditor(environmentId, editors, workspaceRoot);
  const fileUrl = useFileUrl(environmentId);
  const createUploadUrl = useAtomCommand(attachmentEnvironment.createUploadUrl, {
    reportFailure: false,
  });
  const writeDiagramCmd = useAtomCommand(sakubanEnvironment.writeDiagram);
  const deleteArtifact = useAtomCommand(sakubanEnvironment.deleteArtifact);
  const [canvas] = useState(() => createRef<SakubanExcalidrawCanvasHandle>());
  const active = diagrams.find((item) => item.path === path);
  const name = active?.name ?? (path ? diagramNameFromPath(path) : "");
  const relativePath = [specDir, path].filter(Boolean).join("/");
  const [source, setSource] = useState({ hash: active?.hash ?? null, nonce: 0 });
  const [url, setUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [controller] = useState(
    () =>
      new SpecSaveController<number>({
        path: path ?? "",
        savedHash: source.hash,
        savedValue: 0,
        debounceMs: 1200,
        async save({ path: target, savedHash }) {
          const exported = await canvas.current?.exportPngBlob();
          if (!exported) return { type: "SAVE_ERROR", message: gt`Diagram is not ready.` };
          const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl ?? null;
          if (!httpBaseUrl) {
            return {
              type: "SAVE_ERROR",
              message: gt`HTTP upload is unavailable for this connection.`,
            };
          }
          const fileName = target.split("/").pop() ?? "diagram.excalidraw.png";
          const minted = await createUploadUrl({
            environmentId,
            input: {
              type: "image",
              name: TrimmedNonEmptyString.make(fileName),
              mimeType: "image/png",
              sizeBytes: exported.blob.size,
            },
          });
          if (minted._tag === "Failure") {
            return { type: "SAVE_ERROR", message: atomCommandFailureMessage(minted, messages) };
          }
          const uploadUrl = resolveAssetUrl(httpBaseUrl, minted.value.relativeUrl);
          if (!uploadUrl) {
            return {
              type: "SAVE_ERROR",
              message: gt`HTTP upload is unavailable for this connection.`,
            };
          }
          let uploadResponse: Response;
          try {
            uploadResponse = await fetch(uploadUrl, {
              method: "POST",
              headers: { "Content-Type": "image/png" },
              body: exported.blob,
            });
          } catch (error) {
            return {
              type: "SAVE_ERROR",
              message: error instanceof Error ? error.message : gt`Failed to upload diagram.`,
            };
          }
          if (!uploadResponse.ok) {
            return {
              type: "SAVE_ERROR",
              message: gt`Failed to upload diagram (${uploadResponse.status}).`,
            };
          }
          const result = await writeDiagramCmd({
            environmentId,
            input: {
              projectId,
              path: TrimmedNonEmptyString.make(target),
              uploadAttachmentId: minted.value.attachmentId,
              baseHash: savedHash === null ? null : TrimmedNonEmptyString.make(savedHash),
            },
          });
          if (result._tag === "Failure")
            return { type: "SAVE_ERROR", message: atomCommandFailureMessage(result, messages) };
          const reply = result.value;
          if (reply.status === "conflict")
            return {
              type: "SAVE_CONFLICT",
              message: gt`This diagram changed on disk.`,
              remoteHash: reply.current?.hash ?? null,
              remoteValue: 0,
            };
          onWorkspaceMutated();
          return {
            type: "SAVE_OK",
            savedHash: reply.artifact.hash,
            savedValue: exported.sceneVersion,
          };
        },
      }),
  );
  const session = useSyncExternalStore(controller.subscribe, controller.getState);
  const saving = isSpecSessionSaving(session);
  const getUrl = useEffectEvent(async () => {
    if (!fileUrl) throw new Error(gt`This connection cannot read files.`);
    return fileUrl(workspaceRoot, relativePath);
  });
  const readable = fileUrl !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mint a fresh authenticated asset URL only on initial open or explicit reload.
  useEffect(() => {
    if (!source.hash || !readable || url !== null) return;
    let cancelled = false;
    void getUrl().then(
      (value) => {
        if (!cancelled) {
          setLoadError(null);
          setUrl(value);
        }
      },
      (error) => {
        if (!cancelled) setLoadError(String(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, readable, url]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the active save and discard handlers with the parent tab.
  useEffect(() => {
    onRegisterFlush?.(() => controller.flush());
    onRegisterDiscard?.(() => controller.dispatch({ type: "DISCARD" }));
    return () => {
      onRegisterFlush?.(null);
      onRegisterDiscard?.(null);
    };
  }, [controller, onRegisterFlush, onRegisterDiscard]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify parent when unsaved diagram edits exist
  useEffect(() => {
    onDirtyChange?.(session.kind !== "clean");
  }, [onDirtyChange, session.kind]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear dirty flag when unmounting diagram session
  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Intercept browser Save while the canvas is mounted and pause pending autosave timers on exit.
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (!path || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      event.stopPropagation();
      void controller.flush();
    }
    window.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      controller.pause();
    };
  }, [controller, path]);

  async function navigate(action: () => void) {
    if (deleting) return;
    const flushed = await controller.flush();
    if (flushed) {
      onDirtyChange?.(false);
      action();
      return;
    }
    const discard = await (requestConfirmDialog(
      gt`Discard unsaved changes? Your changes could not be saved.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (discard) {
      controller.dispatch({ type: "DISCARD" });
      onDirtyChange?.(false);
      action();
    }
  }
  function handleCreateSubmit() {
    void navigate(() => {
      const baseSlug = slugifyDiagramName(newName);
      const next = nextUniqueDiagramPath(baseSlug, diagrams, path);
      setIsCreating(false);
      setNewName("");
      onSelectPath(next);
    });
  }
  async function copyLink() {
    if (!path) return;
    const target = active
      ? artifactWikilinkTarget(workspace, active)
      : `diagram:${path.replace(/^diagrams\//i, "").replace(/(?:\.excalidraw)?\.png$/i, "")}`;
    try {
      await navigator.clipboard.writeText(`[[${target}|${name}]]`);
      toastManager.add({ type: "success", title: gt`Wikilink copied` });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not copy wikilink` });
    }
  }
  async function remove() {
    if (!path || !(await requestConfirmDialog(gt`Delete ${name}?`, { variant: "destructive" })))
      return;
    setDeleting(true);
    const flushed = await controller.flush();
    if (!flushed) {
      setDeleting(false);
      return;
    }
    const hash = controller.getState().savedHash;
    if (hash) {
      const result = await deleteArtifact({
        environmentId,
        input: {
          projectId,
          path: TrimmedNonEmptyString.make(path),
          baseHash: TrimmedNonEmptyString.make(hash),
        },
      });
      if (result._tag === "Failure") {
        toastManager.add({ type: "error", title: atomCommandFailureMessage(result, messages) });
        setDeleting(false);
        return;
      }
      if (result.value.status === "conflict") {
        toastManager.add({
          type: "error",
          title: gt`Diagram changed on disk. Delete cancelled.`,
        });
        onWorkspaceMutated();
        setDeleting(false);
        return;
      }
      onWorkspaceMutated();
    }
    controller.dispatch({ type: "DISCARD" });
    onDirtyChange?.(false);
    setDeleting(false);
    onSelectPath(diagrams.find((item) => item.path !== path)?.path ?? null, {
      path,
      hash: active?.hash ?? null,
    });
  }
  const key = `${environmentId}:${projectId}:${path}:${source.nonce}`;
  const items =
    path && !active ? [...diagrams, { path, name, width: null, height: null }] : diagrams;
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border/60">
        {returnToSectionRef && (
          <Button
            variant="ghost"
            size="sm"
            disabled={deleting}
            onClick={() => onNavigateToSection(returnToSectionRef)}
          >
            <T>Back to card</T>
          </Button>
        )}
        <div className="flex items-center gap-2 p-3 text-sm font-medium">
          <T>Diagrams</T>
          <Badge variant="secondary">{items.length}</Badge>
          {canWrite && (
            <Button
              className="ml-auto"
              size="sm"
              variant="outline"
              onClick={() => {
                setIsCreating((prev) => !prev);
                setNewName("");
              }}
            >
              <T>+ New</T>
            </Button>
          )}
        </div>
        {isCreating && canWrite ? (
          <form
            className="flex flex-col gap-1.5 border-b border-border/60 bg-muted/30 p-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              handleCreateSubmit();
            }}
          >
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={gt`e.g. checkout-arch`}
              aria-label={gt`New diagram name`}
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
              <Button type="submit" size="xs">
                <T>Create</T>
              </Button>
            </div>
          </form>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto px-2">
          {items.map((item) => (
            <Button
              key={item.path}
              variant={path === item.path ? "secondary" : "ghost"}
              aria-pressed={path === item.path}
              className="w-full justify-start"
              onClick={() => void navigate(() => onSelectPath(item.path))}
            >
              <span className="truncate">{item.name}</span>
              {item.width && item.height ? (
                <span className="ml-auto text-xs text-muted-foreground">
                  {item.width}×{item.height}
                </span>
              ) : null}
            </Button>
          ))}
        </div>
        {path && (
          <div className="max-h-[40%] overflow-auto border-t border-border/60 p-3 text-xs">
            <h3 className="mb-2 font-medium">
              <T>Referenced by</T>
            </h3>
            {findArtifactBacklinks(workspace, "diagram", path).map((section) => (
              <Button
                key={section.ref}
                size="sm"
                variant="ghost"
                className="w-full justify-start"
                disabled={deleting}
                onClick={() => onNavigateToSection(section.ref)}
              >
                <span className="truncate">{section.title}</span>
              </Button>
            ))}
            <Button size="sm" variant="outline" className="mt-2" onClick={() => void copyLink()}>
              <T>Copy wikilink</T>
            </Button>
          </div>
        )}
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!path ? (
          <div className="m-auto flex flex-col items-center gap-3 text-sm text-muted-foreground">
            <T>No diagrams yet</T>
            {canWrite && (
              <Button
                onClick={() => {
                  setIsCreating(true);
                  setNewName("");
                }}
              >
                <T>New diagram</T>
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-border/60 p-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{name}</div>
                <div className="truncate text-xs text-muted-foreground">{path}</div>
              </div>
              <Badge variant="secondary">
                {saving
                  ? gt`Saving…`
                  : session.kind === "conflict"
                    ? gt`Conflict`
                    : session.kind === "clean" && session.savedHash
                      ? gt`Saved`
                      : gt`Unsaved`}
              </Badge>
              {canWrite && (
                <Button
                  size="sm"
                  disabled={session.kind !== "dirty" || deleting}
                  onClick={() => void controller.flush()}
                >
                  <T>Save</T>
                  <kbd>⌘S</kbd>
                </Button>
              )}
              {session.savedHash && editors.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const result = await openEditor(joinHostPath(workspaceRoot, relativePath), {
                      exactPath: true,
                    });
                    if (result._tag === "Failure")
                      toastManager.add({
                        type: "error",
                        title: atomCommandFailureMessage(result, messages),
                      });
                  }}
                >
                  {openInEditorMenuLabel(preferred, messages)}
                </Button>
              )}
              {canWrite && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={deleting || saving}
                  onClick={() => void remove()}
                >
                  <T>Delete</T>
                </Button>
              )}
            </div>
            {session.kind === "dirty" && session.errorMessage && (
              <div role="alert" className="p-2 text-xs text-destructive">
                {session.errorMessage}
              </div>
            )}
            {session.kind === "conflict" && (
              <div role="alert" className="flex items-center gap-2 bg-muted p-2 text-xs">
                {session.conflictMessage}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    controller.dispatch({ type: "ACCEPT_REMOTE" });
                    setUrl(null);
                    setLoadError(null);
                    setSource({ hash: session.remoteHash, nonce: source.nonce + 1 });
                    onWorkspaceMutated();
                  }}
                >
                  <T>Reload from disk</T>
                </Button>
                {canWrite && (
                  <Button
                    size="sm"
                    onClick={() => {
                      controller.rebaseSavedHash(session.remoteHash);
                      void controller.flush();
                    }}
                  >
                    <T>Overwrite with mine</T>
                  </Button>
                )}
              </div>
            )}
            <div className="relative min-h-0 flex-1">
              {source.hash && !url && !readable ? (
                <T>This connection cannot read files.</T>
              ) : loadError && !url ? (
                <div role="alert" className="p-3 text-sm text-destructive">
                  {loadError}
                </div>
              ) : source.hash && !url ? (
                <T>Loading diagram…</T>
              ) : (
                <Suspense fallback={<T>Loading diagram…</T>}>
                  <LazyExcalidrawCanvas
                    key={key}
                    diagramKey={key}
                    initialPngUrl={url}
                    theme={resolvedTheme}
                    readOnly={!canWrite || deleting}
                    canvasRef={canvas}
                    onReady={(value) =>
                      controller.dispatch({
                        type: "REMOTE_SYNC",
                        hash: controller.getState().savedHash,
                        value,
                      })
                    }
                    onSceneChange={(version) => {
                      if (canWrite && !deleting) controller.edit(version);
                    }}
                  />
                </Suspense>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
