import { isSpecThreadDrifted, isSpecThreadSteered } from "@t3tools/client-runtime/sakuban";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SakubanThreadRunTelemetry } from "@t3tools/contracts/sakuban";
import type { Section, SpecFileData, SpecWorkspace } from "@t3tools/shared/sakuban";
import { T } from "gt-react";
import { ArrowUpRightIcon, Columns2Icon, FileDiffIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "~/components/ui/empty";
import { textDirection } from "~/textDirection";
import { useSakubanThreadTelemetry } from "~/state/sakuban";
import { SakubanMarkdown } from "./SakubanMarkdown";
import { SakubanProposalReview } from "./SakubanProposalReview";
import { SakubanRunMetrics } from "./SakubanRunTelemetry";
import {
  SakubanThreadDot,
  SakubanThreadStatusLabel,
  useThreadModelLabel,
} from "./SakubanThreadStatus";

export interface SakubanCompareViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspace: SpecWorkspace;
  readonly files: ReadonlyArray<SpecFileData>;
  readonly section: Section;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onSelectSection?: ((ref: string) => void) | undefined;
  readonly onProposalApplied?: (() => void) | undefined;
  readonly onOpenSpecChanges?: ((threadId: ThreadId) => void) | undefined;
}

export function SakubanCompareView({
  environmentId,
  projectId,
  workspace,
  files,
  section,
  threads,
  onOpenThread,
  onSelectSection,
  onProposalApplied,
  onOpenSpecChanges,
}: SakubanCompareViewProps) {
  const [openProposalThreadIds, setOpenProposalThreadIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const telemetryById = useSakubanThreadTelemetry(environmentId, projectId, threads, true);

  const toggleProposals = (threadId: string) => {
    setOpenProposalThreadIds((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) {
        next.delete(threadId);
      } else {
        next.add(threadId);
      }
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col divide-y divide-border/60 overflow-hidden @container @4xl:flex-row @4xl:divide-x @4xl:divide-y-0">
      <aside className="flex max-h-60 w-full shrink-0 flex-col gap-3 overflow-y-auto bg-background/60 p-4 @4xl:max-h-none @4xl:w-80">
        <div className="flex flex-col gap-1">
          <span dir="ltr" className="font-mono text-2xs text-muted-foreground">
            {section.ref}
          </span>
          <h2
            dir={textDirection(section.title)}
            className="text-base font-semibold text-foreground"
          >
            {section.title}
          </h2>
        </div>
        {section.body.trim() ? (
          <SakubanMarkdown
            text={section.body}
            workspace={workspace}
            chapterKey={section.chapterKey}
            onSelectSection={onSelectSection ?? (() => {})}
            className="text-xs leading-relaxed text-foreground/85"
          />
        ) : (
          <div className="text-xs text-muted-foreground">
            <T>No prose yet.</T>
          </div>
        )}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 divide-x divide-border/60 overflow-x-auto">
        {threads.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Columns2Icon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No threads to compare</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Select two or more threads on this section to compare runs side-by-side.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          threads.map((thread) => (
            <CompareThreadColumn
              key={thread.id}
              thread={thread}
              telemetry={telemetryById.get(thread.id) ?? null}
              showingProposals={openProposalThreadIds.has(thread.id)}
              toggleProposals={toggleProposals}
              environmentId={environmentId}
              workspace={workspace}
              files={files}
              onOpenThread={onOpenThread}
              onOpenSpecChanges={onOpenSpecChanges}
              onProposalApplied={onProposalApplied}
            />
          ))
        )}
      </div>
    </div>
  );
}

function CompareThreadColumn({
  thread,
  telemetry,
  showingProposals,
  toggleProposals,
  environmentId,
  workspace,
  files,
  onOpenThread,
  onOpenSpecChanges,
  onProposalApplied,
}: Pick<
  SakubanCompareViewProps,
  | "environmentId"
  | "workspace"
  | "files"
  | "onOpenThread"
  | "onOpenSpecChanges"
  | "onProposalApplied"
> & {
  readonly thread: EnvironmentThreadShell;
  readonly telemetry: SakubanThreadRunTelemetry | null;
  readonly showingProposals: boolean;
  readonly toggleProposals: (threadId: ThreadId) => void;
}) {
  const modelLabel = useThreadModelLabel(thread);
  const steered = isSpecThreadSteered(thread);
  const drifted = isSpecThreadDrifted(thread, workspace);

  const assistantPreview = telemetry?.latestAssistantPreview?.trim() ?? "";
  const isWorking = thread.latestRun?.status === "running" || thread.runtime?.status === "running";

  return (
    <div className="flex min-w-72 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span dir="ltr" className="truncate text-sm font-semibold text-foreground">
            {modelLabel}
          </span>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <SakubanThreadDot thread={thread} />
              <SakubanThreadStatusLabel thread={thread} />
            </span>
            {steered ? (
              <Badge size="sm" variant="outline">
                <T>Steered</T>
              </Badge>
            ) : null}
            {drifted ? (
              onOpenSpecChanges ? (
                <Badge
                  size="sm"
                  variant="warning"
                  render={<button type="button" onClick={() => onOpenSpecChanges(thread.id)} />}
                >
                  <T>Spec changed</T>
                </Badge>
              ) : (
                <Badge size="sm" variant="warning">
                  <T>Spec changed</T>
                </Badge>
              )
            ) : null}
          </div>
          <SakubanRunMetrics thread={thread} telemetry={telemetry} variant="detailed" />
        </div>
        <Button size="xs" variant="outline" onClick={() => onOpenThread(thread.id)}>
          <T>Open chat</T>
          <ArrowUpRightIcon />
        </Button>
      </div>

      <div className="rounded-lg border border-border/60 bg-card p-3 text-xs leading-relaxed text-foreground/90">
        {assistantPreview.length > 0 ? (
          <p dir={textDirection(assistantPreview)} className="whitespace-pre-wrap wrap-anywhere">
            {assistantPreview}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Thread</T>
            </span>
            {thread.title ? (
              <span dir={textDirection(thread.title)} className="text-foreground">
                {thread.title}
              </span>
            ) : null}
            {isWorking ? (
              <span className="text-muted-foreground">
                <T>Waiting for first reply…</T>
              </span>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div>
          <Button size="xs" variant="ghost" onClick={() => toggleProposals(thread.id)}>
            <FileDiffIcon />
            {showingProposals ? <T>Hide spec proposals</T> : <T>Review spec proposals</T>}
          </Button>
        </div>
        {showingProposals ? (
          <SakubanProposalReview
            key={`${environmentId}:${thread.id}`}
            thread={thread}
            currentFiles={files}
            onApplied={onProposalApplied ?? (() => {})}
          />
        ) : null}
      </div>
    </div>
  );
}
