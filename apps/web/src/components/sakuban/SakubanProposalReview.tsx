import { useAtomValue } from "@effect/atom-react";
import { declinedProposalId, splitProposals } from "@t3tools/client-runtime/sakuban";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  deleteSection,
  hashText,
  insertSource,
  merge,
  parseChapter,
  replaceSectionSource,
  resolveMerge,
  sectionInChapter,
  type MergeChoice,
  type MergeConflict,
  type Proposal,
  type ProposalKind,
  type SpecArtifactDescriptor,
  type SpecFileData,
} from "@t3tools/shared/sakuban";
import { structuredPatch } from "diff";
import { getMessages, msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { sakubanEnvironment, threadSpecProposalsAtom } from "~/state/sakuban";
import { useAtomCommand } from "~/state/use-atom-command";
import { SakubanInlineAlert } from "./SakubanAuxPanel";
import { useDeclinedProposals } from "./sakubanProposals";

const KIND_LABELS = {
  change: msg({ context: "spec proposal: the section's text changed" })`Changed`,
  add: msg("New section"),
  remove: msg({ context: "spec proposal: the section is deleted" })`Removed`,
  "new-chapter": msg("New chapter"),
  "remove-chapter": msg("Chapter removed"),
} satisfies Record<ProposalKind, unknown>;

const STATECHART_KIND_LABELS = {
  ...KIND_LABELS,
  change: msg("Statechart changed"),
  "new-chapter": msg("New statechart"),
  "remove-chapter": msg("Statechart removed"),
} satisfies Record<ProposalKind, unknown>;

const isStatechart = (path: string) => path.endsWith(".machine.json");

const NO_FILES = [] as const;
const CONTEXT_LINES = 2;
const MAX_DIFF_PREVIEW_CHARS = 100_000;
const MAX_DIFF_PREVIEW_LINES = 1_500;

interface DiffRow {
  readonly id: string;
  readonly kind: "same" | "add" | "remove" | "gap";
  readonly line: string;
}

const terminated = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

function countLines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

function diffRows(before: string, after: string): DiffRow[] | null {
  const oldText = terminated(before);
  const newText = terminated(after);
  if (oldText.length + newText.length > MAX_DIFF_PREVIEW_CHARS) return null;
  const oldLineCount = countLines(oldText);
  const newLineCount = countLines(newText);
  if (oldLineCount > MAX_DIFF_PREVIEW_LINES || newLineCount > MAX_DIFF_PREVIEW_LINES) return null;
  const patch = structuredPatch("", "", oldText, newText, "", "", {
    context: CONTEXT_LINES,
    maxEditLength: MAX_DIFF_PREVIEW_LINES,
  });
  if (!patch) return null;
  const rows: DiffRow[] = [];
  let shownTo = 0;
  for (const hunk of patch.hunks) {
    if (hunk.oldStart > shownTo + 1) {
      rows.push({ id: `gap-${hunk.oldStart}`, kind: "gap", line: "" });
    }
    hunk.lines.forEach((line, index) => {
      const kind = line[0] === "+" ? "add" : line[0] === "-" ? "remove" : "same";
      rows.push({ id: `${hunk.oldStart}-${hunk.newStart}-${index}`, kind, line: line.slice(1) });
    });
    shownTo = Math.max(shownTo, hunk.oldStart + hunk.oldLines - 1);
  }
  if (rows.length > 0 && shownTo < oldLineCount) {
    rows.push({ id: "gap-end", kind: "gap", line: "" });
  }
  return rows;
}

export function DiffPreview({
  before,
  after,
}: {
  readonly before: string;
  readonly after: string;
}) {
  const rows = diffRows(before, after);
  if (rows === null) {
    return (
      <div className="rounded-md bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
        <T>Diff preview omitted for large file</T>
      </div>
    );
  }
  return (
    <div className="max-h-64 overflow-y-auto rounded-md bg-muted/30 py-1 font-mono text-2xs leading-relaxed">
      {rows.map((row) =>
        row.kind === "gap" ? (
          <div key={row.id} aria-hidden className="px-2 text-muted-foreground/60 select-none">
            ⋯
          </div>
        ) : (
          <div
            key={row.id}
            className={cn(
              "flex gap-2 px-2",
              row.kind === "add"
                ? "bg-success/12 text-success-foreground"
                : row.kind === "remove"
                  ? "bg-destructive/12 text-destructive-foreground"
                  : "text-muted-foreground",
            )}
          >
            <span className="w-2 shrink-0 select-none">
              {row.kind === "add" ? "+" : row.kind === "remove" ? "-" : null}
            </span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
              {row.line || " "}
            </span>
          </div>
        ),
      )}
    </div>
  );
}

function ConflictSide({ text, label }: { readonly text: string; readonly label: string }) {
  return (
    <pre
      aria-label={label}
      className="min-w-0 rounded bg-muted/40 p-1.5 font-mono text-2xs whitespace-pre-wrap wrap-anywhere"
    >
      {text || <T context="this side of an overlapping edit deleted the text">(deleted)</T>}
    </pre>
  );
}

function ConflictChoices({
  conflicts,
  choices,
  onChoose,
}: {
  readonly conflicts: ReadonlyArray<MergeConflict>;
  readonly choices: ReadonlyArray<MergeChoice>;
  readonly onChoose: (index: number, choice: MergeChoice) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-warning-foreground">
        <T>
          <Plural n={conflicts.length} one="You both edited this part. Choose what to keep.">
            You both edited <Var>{conflicts.length}</Var> parts. Choose what to keep in each.
          </Plural>
        </T>
      </p>
      {conflicts.map((conflict, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a choice belongs to the overlap's position
        <div key={index} className="flex flex-col gap-1.5">
          <ToggleGroup
            aria-label={gt`Version to keep`}
            value={[choices[index] ?? "theirs"]}
            onValueChange={(next) => {
              const choice = next[0];
              if (choice === "mine" || choice === "theirs" || choice === "both") {
                onChoose(index, choice);
              }
            }}
          >
            <Toggle value="mine">
              <T context="keep my version of an overlapping edit">Mine</T>
            </Toggle>
            <Toggle value="theirs">
              <T context="keep the agent's version of an overlapping edit">Theirs</T>
            </Toggle>
            <Toggle value="both">
              <T context="keep both versions of an overlapping edit">Both</T>
            </Toggle>
          </ToggleGroup>
          <div className="grid grid-cols-2 gap-2">
            <ConflictSide text={conflict.mine} label={gt`My version`} />
            <ConflictSide text={conflict.theirs} label={gt`Their version`} />
          </div>
        </div>
      ))}
    </div>
  );
}

function mergedText(
  { base, current, proposed }: Proposal,
  choices: ReadonlyArray<MergeChoice> | undefined,
): string {
  const merged = merge(base, current, proposed);
  return merged.clean
    ? merged.text
    : resolveMerge(
        base,
        current,
        proposed,
        choices ?? merged.conflicts.map(() => "theirs" as const),
      );
}

/** The file's content with the proposal applied, or null when its section is gone. */
function applyProposal(
  proposal: Proposal,
  existing: SpecFileData | null,
  choices: ReadonlyArray<MergeChoice> | undefined,
): string | null {
  if (proposal.kind === "new-chapter") return proposal.proposed;
  if (existing === null) return null;
  if (isStatechart(proposal.path)) return mergedText(proposal, choices);
  const chapter = parseChapter({ path: existing.path, content: existing.content });
  if (proposal.kind === "add") {
    if (proposal.insert === null) return null;
    const before = proposal.beforeId === null ? null : sectionInChapter(chapter, proposal.beforeId);
    return insertSource(chapter, before, proposal.insert);
  }
  const section =
    proposal.sectionId === null ? null : sectionInChapter(chapter, proposal.sectionId);
  if (!section) return null;
  if (proposal.kind === "remove") return deleteSection(chapter, section);
  return replaceSectionSource(chapter, section, mergedText(proposal, choices));
}

function ProposalItem({
  proposal,
  choices,
  disabled,
  acceptDisabled,
  applying,
  onChoose,
  onAccept,
  onDecline,
}: {
  readonly proposal: Proposal;
  readonly choices: ReadonlyArray<MergeChoice> | undefined;
  readonly disabled: boolean;
  readonly acceptDisabled: boolean;
  readonly applying: boolean;
  readonly onChoose: (choices: ReadonlyArray<MergeChoice>) => void;
  readonly onAccept: () => void;
  readonly onDecline: () => void;
}) {
  const m = useMessages();
  const merged =
    proposal.kind === "change" ? merge(proposal.base, proposal.current, proposal.proposed) : null;
  const conflicts = merged !== null && !merged.clean ? merged.conflicts : null;
  const titleIsPath = proposal.title === proposal.path;
  const removes = proposal.kind === "remove" || proposal.kind === "remove-chapter";

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Badge size="sm" variant="secondary">
          {m((isStatechart(proposal.path) ? STATECHART_KIND_LABELS : KIND_LABELS)[proposal.kind])}
        </Badge>
        <span
          dir={titleIsPath ? "ltr" : "auto"}
          className={cn(
            "min-w-0 truncate text-xs font-medium text-foreground",
            titleIsPath && "font-mono",
          )}
        >
          {proposal.title}
        </span>
        {titleIsPath ? null : (
          <span dir="ltr" className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
            {proposal.path}
          </span>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button size="xs" variant="ghost" disabled={disabled} onClick={onDecline}>
            <T context="verb, decline a spec proposal">Decline</T>
          </Button>
          <Button
            size="xs"
            variant={removes ? "destructive-outline" : "default"}
            disabled={disabled || acceptDisabled}
            onClick={onAccept}
          >
            {applying ? (
              <T>Applying…</T>
            ) : removes ? (
              <T context="verb, delete this part of the spec">Remove</T>
            ) : (
              <T context="verb, accept a spec proposal">Accept</T>
            )}
          </Button>
        </div>
      </div>
      {conflicts === null ? (
        <DiffPreview
          before={proposal.current}
          after={merged?.clean ? merged.text : proposal.proposed}
        />
      ) : (
        <ConflictChoices
          conflicts={conflicts}
          choices={choices ?? []}
          onChoose={(index, choice) =>
            onChoose(
              conflicts.map((_, at) => (at === index ? choice : (choices?.[at] ?? "theirs"))),
            )
          }
        />
      )}
    </li>
  );
}

export function SakubanProposalReview({
  thread,
  currentFiles,
  artifacts,
  onApplied,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly currentFiles: ReadonlyArray<SpecFileData>;
  /** When given, a statechart edited since the proposals were read makes them read again. */
  readonly artifacts?: ReadonlyArray<SpecArtifactDescriptor> | undefined;
  readonly onApplied: () => void;
}) {
  const gt = useGT();
  const hasCheckout = thread.worktreePath !== null || thread.branch !== null;
  const statechartRevision =
    artifacts &&
    JSON.stringify(
      artifacts.filter(({ path }) => isStatechart(path)).map(({ path, hash }) => [path, hash]),
    );
  const query = useEnvironmentQuery(
    hasCheckout ? revisionedQuery(threadSpecProposalsAtom(thread), statechartRevision) : null,
  );
  const writeChapter = useAtomCommand(sakubanEnvironment.writeChapter);
  const deleteChapter = useAtomCommand(sakubanEnvironment.deleteChapter);
  const writeStatechart = useAtomCommand(sakubanEnvironment.writeStatechart);
  const deleteArtifact = useAtomCommand(sakubanEnvironment.deleteArtifact);
  const canWrite = useAtomValue(
    sakubanEnvironment.writeChapter.permissionAtom(thread.environmentId),
  );
  const canDelete = useAtomValue(
    sakubanEnvironment.deleteChapter.permissionAtom(thread.environmentId),
  );
  const canWriteStatechart = useAtomValue(
    sakubanEnvironment.writeStatechart.permissionAtom(thread.environmentId),
  );
  const canDeleteArtifact = useAtomValue(
    sakubanEnvironment.deleteArtifact.permissionAtom(thread.environmentId),
  );
  const { declined, decline, restore } = useDeclinedProposals();
  const [choicesById, setChoicesById] = useState<ReadonlyMap<string, ReadonlyArray<MergeChoice>>>(
    new Map(),
  );
  const [applyingId, setApplyingId] = useState<string | null>(null);

  if (query.data === null && query.error !== null) {
    return (
      <SakubanInlineAlert variant="error" message={query.error} onRetry={() => query.refresh()} />
    );
  }
  if (query.data === null && query.isPending) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Loading spec proposals…</T>
      </p>
    );
  }

  const proposedFiles = query.data?.files ?? NO_FILES;
  // The workspace lists statecharts without their text, so the proposals bring it. Hashing that
  // text, not the newest listing, makes a save over an edit nobody reviewed here a conflict.
  const files = [
    ...currentFiles,
    ...proposedFiles.flatMap(({ path, currentContent: content }): SpecFileData[] =>
      isStatechart(path) && content !== null
        ? [{ path, content, hash: hashText(content), mtimeMs: 0 }]
        : [],
    ),
  ];
  const split = splitProposals(proposedFiles, files, thread.id, declined);

  const canAccept = (proposal: Proposal) => {
    const statechart = isStatechart(proposal.path);
    if (proposal.kind === "remove-chapter") return statechart ? canDeleteArtifact : canDelete;
    return statechart ? canWriteStatechart : canWrite;
  };

  const accept = async (proposal: Proposal, id: string) => {
    if (!canAccept(proposal)) return;
    const statechart = isStatechart(proposal.path);
    const existing = files.find((file) => file.path === proposal.path) ?? null;
    const target = { projectId: thread.projectId, path: TrimmedNonEmptyString.make(proposal.path) };
    const baseHash = existing === null ? null : TrimmedNonEmptyString.make(existing.hash);
    let request;
    if (proposal.kind === "remove-chapter") {
      if (baseHash === null) return;
      const command = {
        environmentId: thread.environmentId,
        input: { ...target, baseHash },
      };
      request = statechart ? deleteArtifact(command) : deleteChapter(command);
    } else {
      const content = applyProposal(proposal, existing, choicesById.get(id));
      if (content === null) return;
      const command = {
        environmentId: thread.environmentId,
        input: { ...target, content, baseHash },
      };
      request = statechart ? writeStatechart(command) : writeChapter(command);
    }
    setApplyingId(id);
    const result = await request;
    setApplyingId(null);

    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not apply the proposal`,
          description: atomCommandFailureMessage(result, await getMessages()),
        }),
      );
      return;
    }
    if (result.value.status === "conflict") {
      toastManager.add({
        type: "warning",
        title: gt`The spec changed in the meantime`,
        description: gt`${{ path: proposal.path }} was edited since you opened it. Review the proposal again.`,
      });
    }
    // A conflict reloads too, so the next review is against what is on disk.
    onApplied();
    if (statechart) query.refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      {split.pending.length === 0 && split.unlisted.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No spec changes to review.</T>
        </p>
      ) : split.pending.length === 0 ? null : (
        <ul className="flex flex-col divide-y divide-border">
          {split.pending.map((proposal) => {
            const id = declinedProposalId(thread.id, proposal);
            return (
              <ProposalItem
                key={id}
                proposal={proposal}
                choices={choicesById.get(id)}
                disabled={applyingId !== null}
                acceptDisabled={!canAccept(proposal)}
                applying={applyingId === id}
                onChoose={(choices) =>
                  setChoicesById((current) => new Map(current).set(id, choices))
                }
                onAccept={() => void accept(proposal, id)}
                onDecline={() => decline(id)}
              />
            );
          })}
        </ul>
      )}
      {split.unlisted.length > 0 ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          <T>
            Some edits can’t be accepted one by one, such as moved sections. Merge the thread’s
            changes to get them: <Var>{split.unlisted.join(", ")}</Var>
          </T>
        </p>
      ) : null}
      {split.declined.length > 0 ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <T>
            <Var>{split.declined.length}</Var> declined
          </T>
          <InlineButton
            tone="muted"
            onClick={() =>
              restore(split.declined.map((proposal) => declinedProposalId(thread.id, proposal)))
            }
          >
            <T>Show again</T>
          </InlineButton>
        </p>
      ) : null}
    </div>
  );
}
