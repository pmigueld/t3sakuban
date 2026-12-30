import type { SakubanProposalFile } from "@t3tools/contracts/sakuban";
import { hashText, listProposals, type Proposal, type SpecFileData } from "@t3tools/shared/sakuban";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";

const DECLINED_KEY = "t3code:sakuban:declined-proposals";
const DECLINED_LIMIT = 500;
const DeclinedProposals = Schema.Array(Schema.String);
const NONE_DECLINED: ReadonlyArray<string> = [];

/** Includes the proposed text, so a proposal its thread changes again comes back. */
const declinedProposalId = (threadId: string, proposal: Proposal): string =>
  `${threadId}:${proposal.key}:${hashText(proposal.proposed)}`;

export function splitProposals(
  files: ReadonlyArray<SakubanProposalFile>,
  currentFiles: ReadonlyArray<SpecFileData>,
  threadId: string,
  declined: ReadonlySet<string>,
): {
  pending: Proposal[];
  declined: Proposal[];
  /** Files with edits no proposal can express, such as sections in a new order. */
  unlisted: string[];
} {
  const contentByPath = new Map(currentFiles.map((file) => [file.path, file.content]));
  const { proposals, beyond } = listProposals(
    files.map((file) => ({
      path: file.path,
      base: file.baseContent,
      proposed: file.proposedContent,
    })),
    (path) => contentByPath.get(path) ?? null,
  );
  const pending: Proposal[] = [];
  const declinedProposals: Proposal[] = [];
  for (const proposal of proposals) {
    const isDeclined = declined.has(declinedProposalId(threadId, proposal));
    (isDeclined ? declinedProposals : pending).push(proposal);
  }
  return { pending, declined: declinedProposals, unlisted: beyond };
}

export function useDeclinedProposals(): {
  readonly declined: ReadonlySet<string>;
  readonly decline: (id: string) => void;
  readonly restore: (ids: ReadonlyArray<string>) => void;
} {
  const [stored, setStored] = useLocalStorage(DECLINED_KEY, NONE_DECLINED, DeclinedProposals);
  return {
    declined: new Set(stored),
    decline: (id) =>
      setStored((current) =>
        [...current.filter((entry) => entry !== id), id].slice(-DECLINED_LIMIT),
      ),
    restore: (ids) => setStored((current) => current.filter((entry) => !ids.includes(entry))),
  };
}
