import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  insertSource,
  listProposals,
  merge,
  parseChapter,
  replaceSectionSource,
  resolveMerge,
  deleteSection,
  sectionInChapter,
  type MergeChoice,
  type Proposal,
  type SpecFileData,
} from "@t3tools/shared/sakuban";
import { T, Var, useGT } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment } from "~/state/sakuban";
import { useAtomCommand } from "~/state/use-atom-command";

export interface SakubanProposalReviewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly currentFiles: ReadonlyArray<SpecFileData>;
  readonly onApplied?: (() => void) | undefined;
}

function buildUnifiedPreview(
  current: string,
  proposed: string,
): Array<{
  readonly id: string;
  readonly kind: "same" | "add" | "remove";
  readonly line: string;
}> {
  const before = current === "" ? [] : current.split("\n");
  const after = proposed === "" ? [] : proposed.split("\n");
  const rows: Array<{
    readonly id: string;
    readonly kind: "same" | "add" | "remove";
    readonly line: string;
  }> = [];
  const max = Math.max(before.length, after.length);
  for (let i = 0; i < max; i++) {
    const a = before[i];
    const b = after[i];
    if (a === b && a !== undefined) {
      rows.push({ id: `${i}-same`, kind: "same", line: a });
    } else {
      if (a !== undefined) rows.push({ id: `${i}-remove`, kind: "remove", line: a });
      if (b !== undefined) rows.push({ id: `${i}-add`, kind: "add", line: b });
    }
  }
  return rows;
}

export function SakubanProposalReview({
  environmentId,
  projectId,
  threadId,
  currentFiles,
  onApplied,
}: SakubanProposalReviewProps) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    sakubanEnvironment.threadProposalsQuery({
      environmentId,
      input: { projectId, threadId },
    }),
  );
  const writeChapterCmd = useAtomCommand(sakubanEnvironment.writeChapter);
  const deleteChapterCmd = useAtomCommand(sakubanEnvironment.deleteChapter);

  const [declinedKeys, setDeclinedKeys] = useState<ReadonlySet<string>>(new Set());
  const [choicesByKey, setChoicesByKey] = useState<ReadonlyMap<string, ReadonlyArray<MergeChoice>>>(
    new Map(),
  );
  const [applyingKey, setApplyingKey] = useState<string | null>(null);

  if (query.isPending && !query.data) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Loading spec proposals…</T>
      </p>
    );
  }

  if (query.error) {
    return <p className="text-xs text-destructive">{query.error}</p>;
  }

  const filesByPath = new Map(currentFiles.map((f) => [f.path, f]));
  const proposalFiles = (query.data?.files ?? []).map((f) => ({
    path: f.path,
    base: f.baseContent,
    proposed: f.proposedContent,
  }));

  const { proposals } = listProposals(
    proposalFiles,
    (path) => filesByPath.get(path)?.content ?? null,
  );
  const visible = proposals.filter((p) => !declinedKeys.has(p.key));

  if (visible.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No pending spec proposals from this thread.</T>
      </p>
    );
  }

  const setHunkChoice = (
    key: string,
    conflictIndex: number,
    choice: MergeChoice,
    count: number,
  ) => {
    setChoicesByKey((prev) => {
      const next = new Map(prev);
      const current = [
        ...(next.get(key) ?? Array.from({ length: count }, () => "theirs" as const)),
      ];
      current[conflictIndex] = choice;
      next.set(key, current);
      return next;
    });
  };

  const acceptProposal = async (proposal: Proposal) => {
    const existing = filesByPath.get(proposal.path) ?? null;
    setApplyingKey(proposal.key);

    if (proposal.kind === "remove-chapter") {
      if (!existing) {
        setApplyingKey(null);
        return;
      }
      const res = await deleteChapterCmd({
        environmentId,
        input: {
          projectId,
          path: TrimmedNonEmptyString.make(proposal.path),
          baseHash: TrimmedNonEmptyString.make(existing.hash),
        },
      });
      setApplyingKey(null);
      if (res._tag === "Success" && res.value.status === "ok") {
        toastManager.add({
          title: gt`Removed ${proposal.path}`,
          type: "success",
        });
        onApplied?.();
      }
      return;
    }

    let nextContent: string | null = null;
    if (proposal.kind === "new-chapter") {
      nextContent = proposal.proposed;
    } else if (existing) {
      const chapter = parseChapter({ path: existing.path, content: existing.content });
      if (proposal.kind === "change" && proposal.sectionId !== null) {
        const section = sectionInChapter(chapter, proposal.sectionId);
        if (section) {
          const merged = merge(proposal.base, proposal.current, proposal.proposed);
          const resolvedText = merged.clean
            ? merged.text
            : resolveMerge(
                proposal.base,
                proposal.current,
                proposal.proposed,
                choicesByKey.get(proposal.key) ?? merged.conflicts.map(() => "theirs" as const),
              );
          nextContent = replaceSectionSource(chapter, section, resolvedText);
        }
      } else if (proposal.kind === "add" && proposal.insert !== null) {
        const before =
          proposal.beforeId !== null ? sectionInChapter(chapter, proposal.beforeId) : null;
        nextContent = insertSource(chapter, before, proposal.insert);
      } else if (proposal.kind === "remove" && proposal.sectionId !== null) {
        const section = sectionInChapter(chapter, proposal.sectionId);
        if (section) {
          nextContent = deleteSection(chapter, section);
        }
      }
    }

    if (nextContent === null) {
      setApplyingKey(null);
      return;
    }

    const res = await writeChapterCmd({
      environmentId,
      input: {
        projectId,
        path: TrimmedNonEmptyString.make(proposal.path),
        content: nextContent,
        baseHash: existing ? TrimmedNonEmptyString.make(existing.hash) : null,
      },
    });
    setApplyingKey(null);

    if (res._tag === "Success") {
      if (res.value.status === "conflict") {
        toastManager.add({
          title: gt`Spec changed externally`,
          description: gt`${proposal.path} was updated on disk. Refresh and review again.`,
          type: "warning",
        });
      } else {
        toastManager.add({
          title: gt`Accepted "${proposal.title}"`,
          type: "success",
        });
        onApplied?.();
      }
    }
  };

  const declineProposal = (key: string) => {
    setDeclinedKeys((prev) => new Set([...prev, key]));
  };

  return (
    <div className="flex flex-col gap-3">
      {visible.map((proposal) => {
        const mergeOutcome =
          proposal.kind === "change"
            ? merge(proposal.base, proposal.current, proposal.proposed)
            : null;
        const conflicts = mergeOutcome && !mergeOutcome.clean ? mergeOutcome.conflicts : [];
        const activeChoices =
          choicesByKey.get(proposal.key) ?? conflicts.map(() => "theirs" as const);
        const diffRows = buildUnifiedPreview(proposal.current, proposal.proposed);

        return (
          <div
            key={proposal.key}
            className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Badge size="sm" variant="secondary">
                  {proposal.kind}
                </Badge>
                <span className="truncate text-xs font-semibold text-foreground">
                  {proposal.title}
                </span>
                <span dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
                  {proposal.path}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={applyingKey === proposal.key}
                  onClick={() => declineProposal(proposal.key)}
                >
                  <XIcon />
                  <T>Decline</T>
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  disabled={applyingKey === proposal.key}
                  onClick={() => void acceptProposal(proposal)}
                >
                  <CheckIcon />
                  {applyingKey === proposal.key ? <T>Applying…</T> : <T>Accept</T>}
                </Button>
              </div>
            </div>

            {conflicts.length > 0 ? (
              <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/8 p-2">
                <span className="text-2xs font-medium text-warning-foreground">
                  {conflicts.length === 1 ? (
                    <T>1 overlapping edit: choose resolution per hunk:</T>
                  ) : (
                    <T>
                      <Var>{conflicts.length}</Var> overlapping edits: choose resolution per hunk:
                    </T>
                  )}
                </span>
                {conflicts.map((conflict, idx) => {
                  const chosen = activeChoices[idx] ?? "theirs";
                  const conflictKey = `${proposal.key}:${conflict.mine}:${conflict.theirs}`;
                  return (
                    <div
                      key={conflictKey}
                      className="flex flex-col gap-1.5 rounded border border-border/60 bg-background p-2"
                    >
                      <div className="flex items-center gap-1">
                        {(["mine", "theirs", "both"] as const).map((opt) => (
                          <Button
                            key={opt}
                            size="micro"
                            variant={chosen === opt ? "default" : "outline"}
                            onClick={() => setHunkChoice(proposal.key, idx, opt, conflicts.length)}
                          >
                            {opt === "mine" ? (
                              <T>Mine</T>
                            ) : opt === "theirs" ? (
                              <T>Theirs</T>
                            ) : (
                              <T>Both</T>
                            )}
                          </Button>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 gap-2 font-mono text-2xs">
                        <pre className="overflow-x-auto rounded bg-muted/40 p-1.5 whitespace-pre-wrap">
                          {conflict.mine || <T>(deleted)</T>}
                        </pre>
                        <pre className="overflow-x-auto rounded bg-primary/8 p-1.5 whitespace-pre-wrap">
                          {conflict.theirs || <T>(deleted)</T>}
                        </pre>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="max-h-48 overflow-y-auto rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-2xs leading-relaxed">
                {diffRows.map((row) => (
                  <div
                    key={row.id}
                    className={
                      row.kind === "add"
                        ? "bg-success/12 text-success-foreground"
                        : row.kind === "remove"
                          ? "bg-destructive/12 text-destructive-foreground"
                          : "text-muted-foreground"
                    }
                  >
                    {row.kind === "add" ? "+ " : row.kind === "remove" ? "- " : "  "}
                    {row.line}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
