import {
  getThreadSpecOrigin,
  isSpecThreadDrifted,
  isSpecThreadSteered,
  type SakubanSectionThreads,
} from "@t3tools/client-runtime/sakuban";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  buildSpecContinuationMessage,
  compileContext,
  shortRevision,
  type RunScope,
  type Section,
  type SectionStatus,
  type SpecFileData,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, Var, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  CopyIcon,
  EyeIcon,
  GitCommitHorizontalIcon,
  HistoryIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import WorkflowThreadPane from "~/components/workflows/WorkflowThreadPane";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment } from "~/state/sakuban";

import { SakubanProposalReview } from "./SakubanProposalReview";

export type GeminiDrawerTab = "threads" | "context" | "proposals" | "history";

export interface GeminiSectionDrawerProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspace: SpecWorkspace;
  readonly section: Section;
  readonly scope: RunScope;
  readonly contextHighlight: boolean;
  readonly dirtySpecFiles: ReadonlyArray<string>;
  readonly sectionThreads: SakubanSectionThreads | undefined;
  readonly activeTab: GeminiDrawerTab;
  readonly onTabChange: (tab: GeminiDrawerTab) => void;
  readonly dockedThreadId: ThreadId | null;
  readonly canDockChat: boolean;
  readonly onClose: () => void;
  readonly onChangeStatus: (ref: string, status: SectionStatus | null) => void | Promise<unknown>;
  readonly onToggleContextHighlight: () => void;
  readonly onRequestRun: (section: Section) => void;
  readonly onSelectThread: (threadId: ThreadId) => void;
  readonly onCloseDockedThread: () => void;
  readonly onOpenFullThread: (threadId: ThreadId) => void;
  readonly onCompareThreads: (threadIds: ReadonlyArray<ThreadId>) => void;
  readonly onWriteChapter: (input: {
    path: string;
    content: string;
    baseHash: string | null;
  }) => Promise<boolean>;
  readonly onDeleteChapter: (input: { path: string; baseHash: string }) => Promise<boolean>;
  readonly onCheckpoint: (message: string) => Promise<boolean>;
  readonly onRefreshWorkspace: () => void;
}

const SECTION_STATUSES: ReadonlyArray<SectionStatus> = [
  "draft",
  "ready",
  "in-progress",
  "done",
  "blocked",
];

function StatusLabel({ status }: { readonly status: SectionStatus }) {
  if (status === "draft") return <T>Draft</T>;
  if (status === "ready") return <T>Ready</T>;
  if (status === "in-progress") return <T>In progress</T>;
  if (status === "done") return <T>Done</T>;
  return <T>Blocked</T>;
}

function ContextRoleLabel({ role }: { readonly role: string }) {
  if (role === "pinned") return <T>Pinned</T>;
  if (role === "preamble") return <T>Preamble</T>;
  if (role === "lineage") return <T>Lineage</T>;
  if (role === "reference") return <T>Reference</T>;
  return <T>Target</T>;
}

function ThreadListItem({
  thread,
  workspace,
  checked,
  onToggleCheck,
  onSelect,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly workspace: SpecWorkspace;
  readonly checked: boolean;
  readonly onToggleCheck: (threadId: ThreadId) => void;
  readonly onSelect: (threadId: ThreadId) => void;
}) {
  const drifted = isSpecThreadDrifted(thread, workspace);
  const steered = isSpecThreadSteered(thread);
  const model = thread.modelSelection.model.trim();

  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-card p-2.5 transition-colors hover:border-border">
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggleCheck(thread.id)}
        aria-label={thread.title}
        className="mt-1 size-3.5 shrink-0 accent-primary"
      />
      <button
        type="button"
        onClick={() => onSelect(thread.id)}
        className="flex min-w-0 flex-1 flex-col gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="truncate text-xs font-medium text-foreground">{thread.title}</span>
        <div className="flex flex-wrap items-center gap-1">
          {model.length > 0 ? (
            <span dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
              {model}
            </span>
          ) : null}
          {drifted ? (
            <Badge size="sm" variant="warning">
              <T>Spec changed</T>
            </Badge>
          ) : null}
          {steered ? (
            <Badge size="sm" variant="outline">
              <T>Steered</T>
            </Badge>
          ) : null}
        </div>
      </button>
    </div>
  );
}

function SectionHistoryTab({
  environmentId,
  projectId,
  sectionRef,
  dirtySpecFiles,
  onCheckpoint,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sectionRef: string;
  readonly dirtySpecFiles: ReadonlyArray<string>;
  readonly onCheckpoint: (message: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [checkpointing, setCheckpointing] = useState(false);

  const historyQuery = useEnvironmentQuery(
    sakubanEnvironment.sectionHistoryQuery({
      environmentId,
      input: {
        projectId,
        sectionRef: TrimmedNonEmptyString.make(sectionRef),
      },
    }),
  );

  const handleCheckpoint = async () => {
    const trimmed = commitMessage.trim();
    if (!trimmed || checkpointing) return;
    setCheckpointing(true);
    const ok = await onCheckpoint(trimmed);
    setCheckpointing(false);
    if (ok) {
      setCommitMessage("");
      historyQuery.refresh();
    }
  };

  const versions = historyQuery.data?.versions ?? [];

  return (
    <div className="flex flex-col gap-3">
      {dirtySpecFiles.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/8 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-warning-foreground">
              <T>Checkpoint spec/</T>
            </span>
            <Badge size="sm" variant="warning">
              <T>
                <Var>{dirtySpecFiles.length}</Var> edited
              </T>
            </Badge>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={commitMessage}
              onChange={(event) => setCommitMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void handleCheckpoint();
                }
              }}
              placeholder={gt`Commit message for spec changes…`}
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
            <Button
              size="xs"
              variant="default"
              disabled={checkpointing || commitMessage.trim().length === 0}
              onClick={() => void handleCheckpoint()}
            >
              <GitCommitHorizontalIcon />
              {checkpointing ? <T>Saving…</T> : <T>Commit</T>}
            </Button>
          </div>
        </div>
      ) : null}

      {historyQuery.isPending && !historyQuery.data ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading section history…</T>
        </p>
      ) : historyQuery.error ? (
        <p className="text-xs text-destructive">{historyQuery.error}</p>
      ) : versions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No git history recorded for this section yet.</T>
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {versions.map((version) => {
            const key = version.commit ? version.commit.sha : `working:${version.title}`;
            const expanded = expandedKey === key;
            return (
              <div key={key} className="flex flex-col rounded-lg border border-border/70 bg-card">
                <button
                  type="button"
                  onClick={() => setExpandedKey(expanded ? null : key)}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {version.commit ? version.commit.subject : <T>Working tree</T>}
                    </span>
                    <div className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground">
                      {version.commit ? (
                        <>
                          <span dir="ltr">{version.commit.shortSha}</span>
                          <span>·</span>
                          <span className="truncate">{version.commit.author}</span>
                        </>
                      ) : (
                        <T>Uncommitted edits</T>
                      )}
                    </div>
                  </div>
                  {expanded ? (
                    <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                </button>
                {expanded ? (
                  <pre className="max-h-56 overflow-auto border-t border-border/60 bg-muted/20 p-2.5 font-mono text-2xs leading-relaxed text-foreground/90 whitespace-pre-wrap">
                    {version.source}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function GeminiSectionDrawer({
  environmentId,
  projectId,
  workspace,
  section,
  scope,
  contextHighlight,
  dirtySpecFiles,
  sectionThreads,
  activeTab,
  onTabChange,
  dockedThreadId,
  canDockChat,
  onClose,
  onChangeStatus,
  onToggleContextHighlight,
  onRequestRun,
  onSelectThread,
  onCloseDockedThread,
  onOpenFullThread,
  onCompareThreads,
  onCheckpoint,
  onRefreshWorkspace,
}: GeminiSectionDrawerProps) {
  const gt = useGT();
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<ThreadId>>(new Set());
  const [showSettled, setShowSettled] = useState(false);
  const [selectedProposalThreadId, setSelectedProposalThreadId] = useState<ThreadId | null>(null);
  const [copiedContext, setCopiedContext] = useState(false);

  const allThreads = sectionThreads?.all ?? [];
  const activeThreads = sectionThreads?.active ?? [];
  const settledThreads = sectionThreads?.settled ?? [];

  const dockedThread =
    dockedThreadId !== null ? (allThreads.find((t) => t.id === dockedThreadId) ?? null) : null;
  const isDocked = dockedThreadId !== null && canDockChat;

  const compiled = compileContext(workspace, section.ref, scope);
  const currentFiles: ReadonlyArray<SpecFileData> = workspace.chapters.map((chapter) => ({
    path: chapter.path,
    content: chapter.content,
    hash: chapter.hash,
    mtimeMs: 0,
  }));

  const effectiveProposalThreadId =
    selectedProposalThreadId !== null && allThreads.some((t) => t.id === selectedProposalThreadId)
      ? selectedProposalThreadId
      : (allThreads[0]?.id ?? null);

  const toggleChecked = (threadId: ThreadId) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) {
        next.delete(threadId);
      } else {
        next.add(threadId);
      }
      return next;
    });
  };

  const validCheckedIds = Array.from(checkedIds).filter((id) =>
    allThreads.some((t) => t.id === id),
  );

  const handleCopyContext = async () => {
    if (!compiled) return;
    await navigator.clipboard.writeText(compiled.text);
    setCopiedContext(true);
    toastManager.add({
      title: gt`Compiled context copied`,
      type: "success",
    });
    setTimeout(() => setCopiedContext(false), 1500);
  };

  const handleCopySpecDiff = async () => {
    if (!dockedThread || !compiled) return;
    const origin = getThreadSpecOrigin(dockedThread);
    if (!origin) return;
    const message = buildSpecContinuationMessage({
      sectionTitle: section.title,
      sectionRef: section.ref,
      scope: origin.scope,
      previousRevision: origin.revision,
      currentContext: compiled,
      changedParts: { target: true, context: [] },
    });
    await navigator.clipboard.writeText(message);
    toastManager.add({
      title: gt`Spec diff copied to clipboard`,
      description: gt`Paste into the thread to bring the agent up to date.`,
      type: "success",
    });
  };

  const dockedDrifted = dockedThread !== null && isSpecThreadDrifted(dockedThread, workspace);

  return (
    <aside
      className={`flex h-full shrink-0 flex-col border-l border-border bg-background ${
        isDocked ? "w-104" : "w-96"
      }`}
    >
      {isDocked ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-muted/20 px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Button size="xs" variant="ghost" onClick={onCloseDockedThread}>
                <ArrowLeftIcon />
                <T>Section</T>
              </Button>
              <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border" />
              <span className="truncate text-xs font-medium text-foreground">{section.title}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button size="xs" variant="outline" onClick={() => onOpenFullThread(dockedThreadId)}>
                <T>Full chat</T>
                <ArrowUpRightIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={onClose}
                aria-label={gt`Close inspector`}
              >
                <XIcon />
              </Button>
            </div>
          </div>

          {dockedDrifted ? (
            <div className="flex items-center justify-between gap-2 border-b border-warning/30 bg-warning/10 px-3 py-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-warning-foreground">
                <AlertTriangleIcon className="size-3.5 shrink-0" />
                <span className="truncate">
                  <T>Spec changed</T>
                </span>
              </div>
              <Button
                size="micro"
                variant="warning-outline"
                onClick={() => void handleCopySpecDiff()}
              >
                <CopyIcon />
                <T>Copy spec diff</T>
              </Button>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col">
            <WorkflowThreadPane
              viaEnvironmentId={environmentId}
              threadRef={{ environmentId, threadId: dockedThreadId }}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="truncate text-sm font-semibold text-foreground">{section.title}</h2>
                <span dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
                  {section.ref}
                </span>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={onClose}
                aria-label={gt`Close inspector`}
              >
                <XIcon />
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {SECTION_STATUSES.map((status) => (
                <Button
                  key={status}
                  size="micro"
                  variant={section.status === status ? "default" : "outline"}
                  onClick={() => void onChangeStatus(section.ref, status)}
                >
                  <StatusLabel status={status} />
                </Button>
              ))}
              {section.status !== null ? (
                <Button
                  size="micro"
                  variant="ghost"
                  onClick={() => void onChangeStatus(section.ref, null)}
                >
                  <T>Clear</T>
                </Button>
              ) : null}
            </div>
          </div>
          <div
            role="tablist"
            className="grid grid-cols-4 border-b border-border bg-muted/20 px-2 pt-1.5"
          >
            {(
              [
                { id: "threads", label: gt`Threads` },
                { id: "context", label: gt`Context` },
                { id: "proposals", label: gt`Proposals` },
                { id: "history", label: gt`History` },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onTabChange(tab.id)}
                  className={`border-b-2 px-2 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                    selected
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
            {activeTab === "threads" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="default"
                    className="flex-1"
                    onClick={() => onRequestRun(section)}
                  >
                    <PlayIcon />
                    <T>Run section (R)</T>
                  </Button>
                  {validCheckedIds.length >= 2 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onCompareThreads(validCheckedIds)}
                    >
                      <Columns2Icon />
                      <T>
                        Compare <Var>{validCheckedIds.length}</Var>
                      </T>
                    </Button>
                  ) : null}
                </div>

                {activeThreads.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>No active threads for this section yet.</T>
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {activeThreads.map((thread) => (
                      <ThreadListItem
                        key={thread.id}
                        thread={thread}
                        workspace={workspace}
                        checked={checkedIds.has(thread.id)}
                        onToggleCheck={toggleChecked}
                        onSelect={onSelectThread}
                      />
                    ))}
                  </div>
                )}

                {settledThreads.length > 0 ? (
                  <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
                    <button
                      type="button"
                      onClick={() => setShowSettled((prev) => !prev)}
                      className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {showSettled ? (
                        <ChevronDownIcon className="size-3.5" />
                      ) : (
                        <ChevronRightIcon className="size-3.5" />
                      )}
                      <T>
                        <Var>{settledThreads.length}</Var> settled
                      </T>
                    </button>
                    {showSettled ? (
                      <div className="flex flex-col gap-2">
                        {settledThreads.map((thread) => (
                          <ThreadListItem
                            key={thread.id}
                            thread={thread}
                            workspace={workspace}
                            checked={checkedIds.has(thread.id)}
                            onToggleCheck={toggleChecked}
                            onSelect={onSelectThread}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : activeTab === "context" ? (
              compiled ? (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card p-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground">
                        <T>
                          ~<Var>{compiled.tokensEstimate}</Var> tokens
                        </T>
                      </span>
                      <span dir="ltr" className="font-mono text-2xs text-muted-foreground">
                        {shortRevision(compiled.revision)} · {scope}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={contextHighlight ? "default" : "outline"}
                        onClick={onToggleContextHighlight}
                      >
                        <EyeIcon />
                        <T>Highlight (X)</T>
                      </Button>
                      <Button size="xs" variant="outline" onClick={() => void handleCopyContext()}>
                        {copiedContext ? <CheckIcon /> : <CopyIcon />}
                        <T>Copy</T>
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    {compiled.parts.map((part) => (
                      <div
                        key={`${part.role}:${part.ref}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card px-2.5 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Badge
                            size="sm"
                            variant={part.role === "target" ? "default" : "secondary"}
                          >
                            <ContextRoleLabel role={part.role} />
                          </Badge>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-xs font-medium text-foreground">
                              {part.title}
                            </span>
                            <span
                              dir="ltr"
                              className="truncate font-mono text-2xs text-muted-foreground"
                            >
                              {part.ref}
                            </span>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                          <T>
                            <Var>{part.chars}</Var> ch
                          </T>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Could not compile context for this section.</T>
                </p>
              )
            ) : activeTab === "proposals" ? (
              allThreads.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Run this section to review spec proposals from linked threads.</T>
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="sakuban-proposal-thread"
                      className="text-2xs font-medium text-muted-foreground"
                    >
                      <T>Thread</T>
                    </label>
                    <select
                      id="sakuban-proposal-thread"
                      value={effectiveProposalThreadId ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        const matched = allThreads.find((t) => t.id === value);
                        setSelectedProposalThreadId(matched ? matched.id : null);
                      }}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {allThreads.map((thread) => (
                        <option key={thread.id} value={thread.id}>
                          {thread.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  {effectiveProposalThreadId ? (
                    <SakubanProposalReview
                      environmentId={environmentId}
                      projectId={projectId}
                      threadId={effectiveProposalThreadId}
                      currentFiles={currentFiles}
                      onApplied={onRefreshWorkspace}
                    />
                  ) : null}
                </div>
              )
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                  <HistoryIcon className="size-3.5" />
                  <T>Section commits</T>
                </div>
                <SectionHistoryTab
                  environmentId={environmentId}
                  projectId={projectId}
                  sectionRef={section.ref}
                  dirtySpecFiles={dirtySpecFiles}
                  onCheckpoint={onCheckpoint}
                />
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
