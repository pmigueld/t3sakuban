import type { SakubanSectionThreads } from "@t3tools/client-runtime/sakuban";
import { SECTION_STATUSES, type Section, type SectionStatus } from "@t3tools/shared/sakuban";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { MoreHorizontalIcon, PencilIcon, Trash2Icon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

const STATUS_LOOKS = {
  draft: {
    label: msg({ context: "spec section status" })`Draft`,
    dot: "border border-muted-foreground/70",
  },
  ready: {
    label: msg({ context: "spec section status" })`Ready`,
    dot: "bg-sky-500 dark:bg-sky-300/80",
  },
  "in-progress": {
    label: msg({ context: "spec section status" })`In progress`,
    dot: "bg-amber-500 dark:bg-amber-300/90",
  },
  done: {
    label: msg({ context: "spec section status" })`Done`,
    dot: "bg-emerald-500 dark:bg-emerald-300/90",
  },
  blocked: {
    label: msg({ context: "spec section status" })`Blocked`,
    dot: "bg-red-500 dark:bg-red-400",
  },
} satisfies Record<SectionStatus, unknown>;

const dotClass = (status: SectionStatus) =>
  cn("size-2 shrink-0 rounded-full", STATUS_LOOKS[status].dot);

function SectionStatusDot({ status }: { readonly status: SectionStatus | null }) {
  const m = useMessages();
  if (status === null) return null;
  const label = m(STATUS_LOOKS[status].label);
  return (
    <SharedTooltipTrigger
      label={label}
      render={<span role="img" aria-label={label} className={dotClass(status)} />}
    />
  );
}

export function SakubanSectionMeta({
  section,
  threads,
  isSelected,
  onStartEdit,
  onSetStatus,
  onDelete,
}: {
  readonly section: Section;
  readonly threads: SakubanSectionThreads | undefined;
  readonly isSelected: boolean;
  readonly onStartEdit: (ref: string) => void;
  readonly onSetStatus: (ref: string, status: SectionStatus | null) => void;
  readonly onDelete: (ref: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const active = threads?.active ?? [];
  const count = active.length;
  const needsAttention = active.some((thread) => threads?.needsAttention.includes(thread));

  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {count > 0 ? (
        <Badge
          size="sm"
          variant={needsAttention ? "warning" : "info"}
          role="img"
          aria-label={gt`${plural({ count }, { one: part`${{ count }} active thread`, other: part`${{ count }} active threads` })}`}
        >
          {count}
        </Badge>
      ) : null}
      <SectionStatusDot status={section.status} />
      {isSelected ? (
        <Menu>
          <MenuTrigger
            render={
              <Button size="icon-micro" variant="ghost-muted" aria-label={gt`Section actions`} />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onStartEdit(section.ref)}>
              <PencilIcon />
              <T context="verb, edit the section's text">Edit</T>
              <MenuShortcut>↵</MenuShortcut>
            </MenuItem>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T context="spec section status">Status</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                aria-label={gt({ context: "spec section status" })`Status`}
                value={section.status ?? "none"}
                onValueChange={(next: SectionStatus | "none") =>
                  onSetStatus(section.ref, next === "none" ? null : next)
                }
              >
                <MenuRadioItem value="none" closeOnClick>
                  <span className="flex items-center gap-2">
                    <span className="size-2 shrink-0" />
                    <T>No status</T>
                  </span>
                </MenuRadioItem>
                {SECTION_STATUSES.map((status) => (
                  <MenuRadioItem key={status} value={status} closeOnClick>
                    <span className="flex items-center gap-2">
                      <span aria-hidden className={dotClass(status)} />
                      {m(STATUS_LOOKS[status].label)}
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => onDelete(section.ref)}>
              <Trash2Icon />
              <T>Delete section</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </span>
  );
}
