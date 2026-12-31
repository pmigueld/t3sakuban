import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RunScope, Section, SpecFileData } from "@t3tools/shared/sakuban";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { GitCommitHorizontalIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment } from "~/state/sakuban";
import { RelativeTime } from "../RelativeTime";
import { DiffPreview, SakubanProposalReview } from "./SakubanProposalReview";
import { SakubanThreadDot, useThreadModelLabel } from "./SakubanThreadStatus";

export function SakubanHistorySheet({
  open,
  onOpenChange,
  environmentId,
  projectId,
  section,
  gitBranch,
  dirtySpecFiles,
  onCheckpoint,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly section: Section | null;
  readonly gitBranch: string | null;
  readonly dirtySpecFiles: ReadonlyArray<string>;
  readonly onCheckpoint: (message: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [message, setMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const canCheckpoint = useAtomValue(sakubanEnvironment.checkpoint.permissionAtom(environmentId));

  const historyQuery = useEnvironmentQuery(
    open && section !== null
      ? sakubanEnvironment.sectionHistoryQuery({
          environmentId,
          input: { projectId, sectionRef: section.ref },
        })
      : null,
  );

  const commits = (historyQuery.data?.versions ?? [])
    .map((version) => version.commit)
    .filter((commit) => commit !== null);

  const handleCommit = async () => {
    const trimmed = message.trim();
    if (!canCheckpoint || !trimmed || committing) return;
    setCommitting(true);
    const ok = await onCheckpoint(trimmed);
    setCommitting(false);
    if (ok) {
      setMessage("");
      historyQuery.refresh();
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>
            <T>Spec history</T>
          </SheetTitle>
          <SheetDescription>
            {gitBranch ? (
              <T>
                Branch{" "}
                <span className="font-mono text-foreground">
                  <Var>{gitBranch}</Var>
                </span>
              </T>
            ) : (
              <T>Checkpoint spec changes and review commit history.</T>
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6">
          {dirtySpecFiles.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Uncommitted spec changes</T>
                </span>
                <Badge size="sm" variant="warning">
                  +<Var>{dirtySpecFiles.length}</Var>
                </Badge>
              </div>
              <ul className="flex flex-col gap-0.5 text-2xs text-muted-foreground">
                {dirtySpecFiles.map((file) => (
                  <li key={file} className="truncate font-mono">
                    {file}
                  </li>
                ))}
              </ul>
              {canCheckpoint ? (
                <form
                  className="mt-1 flex items-center gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCommit();
                  }}
                >
                  <Input
                    size="sm"
                    placeholder={gt`Checkpoint commit message…`}
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    disabled={committing}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={committing || message.trim().length === 0}
                  >
                    {committing ? <T>Committing…</T> : <T>Commit</T>}
                  </Button>
                </form>
              ) : (
                <p className="text-2xs text-muted-foreground">
                  <T>Read-only access: you cannot create checkpoint commits on this environment.</T>
                </p>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              <T>Working tree for spec files is clean.</T>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              {section ? (
                <T>
                  Commits touching{" "}
                  <span className="text-foreground">
                    <Var>{section.title}</Var>
                  </span>
                </T>
              ) : (
                <T>Recent commits</T>
              )}
            </h3>

            {historyQuery.error && !historyQuery.data ? (
              <div className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                <p className="text-xs text-destructive-foreground">{historyQuery.error}</p>
                <Button size="xs" variant="outline" onClick={() => historyQuery.refresh()}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : historyQuery.isPending ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading history…</T>
              </p>
            ) : commits.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No commits found for this section yet.</T>
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/60">
                {commits.map((commit) => (
                  <li key={commit.sha} className="flex flex-col gap-1 px-3 py-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-foreground">{commit.subject}</span>
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {commit.shortSha}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                      <GitCommitHorizontalIcon className="size-3 shrink-0" />
                      <span className="truncate">{commit.author}</span>
                      <span>·</span>
                      <RelativeTime timestamp={commit.date} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

function ProposalThreadTab({
  thread,
  selected,
  onSelect,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const model = useThreadModelLabel(thread);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "border-border bg-accent text-accent-foreground"
          : "border-transparent bg-muted/40 text-muted-foreground hover:text-foreground",
      )}
    >
      <SakubanThreadDot thread={thread} />
      <span className="truncate">{model}</span>
    </button>
  );
}

export function SakubanProposalsSheet({
  open,
  onOpenChange,
  environmentId,
  section,
  threads,
  selectedThreadId,
  onSelectThread,
  currentFiles,
  onApplied,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly section: Section | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly selectedThreadId: ThreadId | null;
  readonly onSelectThread: (threadId: ThreadId) => void;
  readonly currentFiles: ReadonlyArray<SpecFileData>;
  readonly onApplied?: (() => void) | undefined;
}) {
  const activeThread =
    (selectedThreadId !== null ? threads.find((t) => t.id === selectedThreadId) : undefined) ??
    threads[0] ??
    null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>
            <T>Spec proposals</T>
          </SheetTitle>
          {section ? <SheetDescription>{section.title}</SheetDescription> : null}
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6">
          {threads.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {threads.map((thread) => (
                <ProposalThreadTab
                  key={thread.id}
                  thread={thread}
                  selected={thread.id === activeThread?.id}
                  onSelect={() => onSelectThread(thread.id)}
                />
              ))}
            </div>
          ) : null}

          {activeThread ? (
            <SakubanProposalReview
              key={`${environmentId}:${activeThread.id}`}
              thread={activeThread}
              currentFiles={currentFiles}
              onApplied={onApplied ?? (() => {})}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No linked threads with spec proposals.</T>
            </p>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}

const SPEC_CHANGE_ROLE_LABELS = {
  target: msg({ context: "spec change role: the target section of the run" })`Target`,
  lineage: msg({ context: "spec change role: an ancestor section of the target" })`Lineage`,
  preamble: msg({ context: "spec change role: the chapter preamble" })`Preamble`,
  reference: msg({ context: "spec change role: a referenced section" })`Reference`,
  pinned: msg({ context: "spec change role: a pinned spec file" })`Pinned`,
} as const;

const SPEC_CHANGE_KIND_LABELS = {
  modified: msg({ context: "spec change kind: the section text changed" })`Changed`,
  added: msg({ context: "spec change kind: the section was added" })`Added`,
  removed: msg({ context: "spec change kind: the section was removed" })`Removed`,
} as const;

const SPEC_CHANGE_KIND_VARIANT = {
  modified: "warning",
  added: "success",
  removed: "error",
} as const;

function SpecChangeSheetContent({
  open,
  onOpenChange,
  environmentId,
  projectId,
  thread,
  specRevisionKey,
  canLaunch,
  onOpenThread,
  onSelectSection,
  onRerunSection,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly thread: EnvironmentThreadShell;
  readonly specRevisionKey: string;
  readonly canLaunch: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onSelectSection: (sectionRef: string) => void;
  readonly onRerunSection: (sectionRef: string, scope: RunScope) => void;
}) {
  const m = useMessages();
  const model = useThreadModelLabel(thread);
  const diffQuery = useEnvironmentQuery(
    open
      ? revisionedQuery(
          sakubanEnvironment.threadSpecDiffQuery({
            environmentId,
            input: { projectId, threadId: thread.id },
          }),
          specRevisionKey,
        )
      : null,
  );

  const data = diffQuery.data;
  const originSectionRef = data?.sectionRef ?? thread.specOrigin?.sectionRef ?? null;
  const sectionLabel = thread.specOrigin?.sectionTitle ?? originSectionRef;
  const scope = data?.scope ?? thread.specOrigin?.scope ?? null;

  return (
    <>
      <SheetHeader>
        <SheetTitle>
          <T>Spec changes</T>
        </SheetTitle>
        <SheetDescription>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium text-foreground">{model}</span>
            {sectionLabel ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{sectionLabel}</span>
              </>
            ) : null}
            {scope ? (
              <Badge size="sm" variant="secondary">
                {scope === "chain" ? (
                  <T context="spec run scope: section and descendants">Chain</T>
                ) : (
                  <T context="spec run scope: single section">Slice</T>
                )}
              </Badge>
            ) : null}
          </span>
        </SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6">
        {diffQuery.error && !data ? (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
            <p className="text-xs text-destructive-foreground">{diffQuery.error}</p>
            <Button size="xs" variant="outline" onClick={() => diffQuery.refresh()}>
              <T>Retry</T>
            </Button>
          </div>
        ) : diffQuery.isPending && !data ? (
          <p className="text-xs text-muted-foreground">
            <T>Loading spec changes…</T>
          </p>
        ) : data && !data.baselineAvailable ? (
          <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <T>The spec snapshot from when this run started is no longer available.</T>
          </div>
        ) : data ? (
          <>
            {data.targetMissing ? (
              <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
                <T>The target section was removed or renamed since this run started.</T>
              </div>
            ) : null}

            {data.changes.length === 0 ? (
              !data.targetMissing ? (
                <p className="text-xs text-muted-foreground">
                  <T>No text differences found against the launch snapshot.</T>
                </p>
              ) : null
            ) : (
              <div className="flex flex-col gap-3">
                {data.changes.map((change) => {
                  const canJump = change.kind !== "removed" && change.ref.includes("#");
                  return (
                    <div
                      key={`${change.role}:${change.ref}`}
                      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {canJump ? (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenChange(false);
                              onSelectSection(change.ref);
                            }}
                            className="min-w-0 truncate text-left text-xs font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            {change.title}
                          </button>
                        ) : (
                          <span className="min-w-0 truncate text-xs font-medium text-foreground">
                            {change.title}
                          </span>
                        )}
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge size="sm" variant="outline">
                            {m(SPEC_CHANGE_ROLE_LABELS[change.role])}
                          </Badge>
                          <Badge size="sm" variant={SPEC_CHANGE_KIND_VARIANT[change.kind]}>
                            {m(SPEC_CHANGE_KIND_LABELS[change.kind])}
                          </Badge>
                        </div>
                      </div>
                      <DiffPreview
                        before={change.beforeText ?? ""}
                        after={change.afterText ?? ""}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </div>

      <div className="flex items-center gap-2 border-t border-border/60 px-6 py-4">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            onOpenChange(false);
            onOpenThread(thread.id);
          }}
        >
          <T>Open thread</T>
        </Button>
        {canLaunch &&
        data !== null &&
        data !== undefined &&
        !data.targetMissing &&
        originSectionRef !== null ? (
          <Button
            size="sm"
            onClick={() => {
              onOpenChange(false);
              onRerunSection(originSectionRef, scope ?? "slice");
            }}
          >
            <T>Run updated section</T>
          </Button>
        ) : null}
      </div>
    </>
  );
}

export function SakubanSpecChangeSheet({
  open,
  onOpenChange,
  environmentId,
  projectId,
  thread,
  specRevisionKey,
  canLaunch,
  onOpenThread,
  onSelectSection,
  onRerunSection,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly thread: EnvironmentThreadShell | null;
  readonly specRevisionKey: string;
  readonly canLaunch: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onSelectSection: (sectionRef: string) => void;
  readonly onRerunSection: (sectionRef: string, scope: RunScope) => void;
}) {
  const suppressFinalFocusRef = useRef(false);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup
        side="right"
        finalFocus={() => {
          if (suppressFinalFocusRef.current) {
            suppressFinalFocusRef.current = false;
            return false;
          }
          return true;
        }}
      >
        {thread !== null ? (
          <SpecChangeSheetContent
            open={open}
            onOpenChange={onOpenChange}
            environmentId={environmentId}
            projectId={projectId}
            thread={thread}
            specRevisionKey={specRevisionKey}
            canLaunch={canLaunch}
            onOpenThread={onOpenThread}
            onSelectSection={onSelectSection}
            onRerunSection={(sectionRef, scope) => {
              suppressFinalFocusRef.current = true;
              onRerunSection(sectionRef, scope);
            }}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
