import type { Section, SpecWorkspace } from "@t3tools/shared/sakuban";
import { T, Var, useGT } from "gt-react";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { Badge } from "~/components/ui/badge";

export interface GeminiQuickSwitcherProps {
  readonly open: boolean;
  readonly workspace: SpecWorkspace | null;
  readonly onSelect: (ref: string) => void;
  readonly onClose: () => void;
}

interface RankedSection {
  readonly section: Section;
  readonly chapterPath: string;
  readonly rank: number;
  readonly index: number;
}

function rankSections(workspace: SpecWorkspace, rawQuery: string): ReadonlyArray<RankedSection> {
  const chapterPathByKey = new Map(workspace.chapters.map((c) => [c.key, c.path]));
  const chapterTitleByKey = new Map(workspace.chapters.map((c) => [c.key, c.title]));
  const query = rawQuery.trim().toLowerCase();

  if (query.length === 0) {
    return workspace.sections.slice(0, 50).map((section, index) => ({
      section,
      chapterPath: chapterPathByKey.get(section.chapterKey) ?? section.chapterKey,
      rank: 0,
      index,
    }));
  }

  const matches: RankedSection[] = [];
  for (let index = 0; index < workspace.sections.length; index += 1) {
    const section = workspace.sections[index];
    if (!section) continue;
    const titleLower = section.title.toLowerCase();
    const refLower = section.ref.toLowerCase();
    const chapterPath = chapterPathByKey.get(section.chapterKey) ?? section.chapterKey;
    const chapterTitle = chapterTitleByKey.get(section.chapterKey) ?? "";
    const bodyLower = section.body.toLowerCase();

    let rank = -1;
    if (titleLower === query) {
      rank = 0;
    } else if (titleLower.startsWith(query)) {
      rank = 1;
    } else if (titleLower.includes(query)) {
      rank = 2;
    } else if (
      refLower.includes(query) ||
      chapterPath.toLowerCase().includes(query) ||
      chapterTitle.toLowerCase().includes(query)
    ) {
      rank = 3;
    } else if (bodyLower.includes(query)) {
      rank = 4;
    }

    if (rank >= 0) {
      matches.push({ section, chapterPath, rank, index });
    }
  }

  matches.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return matches.slice(0, 50);
}

function GeminiQuickSwitcherDialog({
  workspace,
  onSelect,
  onClose,
}: {
  readonly workspace: SpecWorkspace;
  readonly onSelect: (ref: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const results = rankSections(workspace, query);
  const clampedIndex = results.length === 0 ? 0 : Math.min(activeIndex, results.length - 1);

  const commitSelection = (ref: string) => {
    onSelect(ref);
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev + 1) % results.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = results[clampedIndex];
      if (target) {
        commitSelection(target.section.ref);
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt`Find section`}
      onKeyDown={handleKeyDown}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-background/60 px-4 pt-20 backdrop-blur-xs"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder={gt`Jump to section, chapter, or text…`}
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
            Esc
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              <T>No matching sections found.</T>
            </div>
          ) : (
            results.map((item, idx) => {
              const isActive = idx === clampedIndex;
              return (
                <button
                  key={item.section.ref}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => commitSelection(item.section.ref)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                    isActive
                      ? "bg-accent text-accent-foreground"
                      : "text-foreground hover:bg-accent/50"
                  }`}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium">{item.section.title}</span>
                    <span dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
                      {item.chapterPath} · {item.section.ref}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.section.status ? (
                      <Badge size="sm" variant="secondary">
                        {item.section.status}
                      </Badge>
                    ) : null}
                    {isActive ? (
                      <CornerDownLeftIcon className="size-3.5 text-muted-foreground" />
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border/70 bg-muted/30 px-3 py-1.5 text-2xs text-muted-foreground">
          <T>
            <Var>{results.length}</Var> sections
          </T>
          <T>↑↓ navigate · Enter jump · Esc close</T>
        </div>
      </div>
    </div>
  );
}

export function GeminiQuickSwitcher({
  open,
  workspace,
  onSelect,
  onClose,
}: GeminiQuickSwitcherProps) {
  if (!open || !workspace) return null;
  return <GeminiQuickSwitcherDialog workspace={workspace} onSelect={onSelect} onClose={onClose} />;
}
