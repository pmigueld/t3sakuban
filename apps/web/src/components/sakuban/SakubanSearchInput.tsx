import { rankSearchSections } from "@t3tools/client-runtime/sakuban";
import type { SpecWorkspace } from "@t3tools/shared/sakuban";
import { T, useGT } from "gt-react";
import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Kbd } from "~/components/ui/kbd";
import { cn, isMacPlatform } from "~/lib/utils";
import { isEditableTarget } from "./sakubanKeys";

export function SakubanSearchInput({
  workspace,
  selectedRef,
  onSelectSection,
  onCloseFocus,
}: {
  readonly workspace: SpecWorkspace | null;
  readonly selectedRef: string | null;
  readonly onSelectSection: (ref: string) => void;
  readonly onCloseFocus?: (() => void) | undefined;
}) {
  const gt = useGT();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Cmd/Ctrl+F to focus the inline board section search input
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "f") return;
      if (isEditableTarget(event.target) && event.target !== inputRef.current) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const chaptersByKey = new Map(
    (workspace?.chapters ?? []).map((chapter) => [chapter.key, chapter]),
  );

  const matches = workspace ? rankSearchSections(workspace, query) : [];
  const open = focused && (workspace?.sections.length ?? 0) > 0;
  const clampedIndex = matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the keyboard-highlighted listbox option scrolled into view
  useEffect(() => {
    if (!open) return;
    optionRefs.current[clampedIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, clampedIndex]);

  const shortcutHint = isMacPlatform(navigator.platform) ? "⌘F" : "Ctrl+F";

  const handleSelect = (ref: string) => {
    onSelectSection(ref);
    setQuery("");
    setFocused(false);
    inputRef.current?.blur();
    onCloseFocus?.();
  };

  return (
    <div ref={containerRef} className="relative w-full max-w-64 min-w-36">
      <div className="relative flex items-center">
        <SearchIcon className="pointer-events-none absolute start-2 size-3.5 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open ? listboxId : undefined}
          aria-activedescendant={
            open && matches.length > 0 ? `${listboxId}-opt-${clampedIndex}` : undefined
          }
          aria-label={gt`Search sections`}
          placeholder={gt`Search sections…`}
          value={query}
          onFocus={() => {
            setFocused(true);
            setActiveIndex(0);
          }}
          onBlur={(event) => {
            if (!containerRef.current?.contains(event.relatedTarget as Node | null)) {
              setFocused(false);
            }
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (matches.length > 0) {
                setActiveIndex((prev) => (prev + 1) % matches.length);
              }
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (matches.length > 0) {
                setActiveIndex((prev) => (prev - 1 + matches.length) % matches.length);
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              const target = matches[clampedIndex];
              if (target) handleSelect(target.ref);
            } else if (event.key === "Escape") {
              event.preventDefault();
              setQuery("");
              setFocused(false);
              inputRef.current?.blur();
              onCloseFocus?.();
            }
          }}
          className="h-7 w-full rounded-md border border-border/70 bg-muted/40 pe-12 ps-7 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
        {query.length > 0 ? (
          <button
            type="button"
            aria-label={gt`Clear search`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery("");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
            className="absolute end-1.5 inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <XIcon className="size-3" />
          </button>
        ) : !focused ? (
          <Kbd aria-hidden className="pointer-events-none absolute end-1.5">
            {shortcutHint}
          </Kbd>
        ) : null}
      </div>

      {open ? (
        <div
          id={listboxId}
          role="listbox"
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md"
        >
          {matches.length === 0 ? (
            <div className="px-2.5 py-3 text-center text-xs text-muted-foreground">
              <T>No matching sections.</T>
            </div>
          ) : (
            matches.map((section, index) => {
              const chapter = chaptersByKey.get(section.chapterKey);
              const isHighlighted = index === clampedIndex;
              const isCurrent = section.ref === selectedRef;
              return (
                <button
                  key={section.ref}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  id={`${listboxId}-opt-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleSelect(section.ref)}
                  className={cn(
                    "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isHighlighted ? "bg-accent text-accent-foreground" : "text-foreground",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{section.title}</span>
                    {isCurrent ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        <T>Current</T>
                      </span>
                    ) : null}
                  </div>
                  {chapter ? (
                    <span className="truncate text-2xs text-muted-foreground">
                      {chapter.title} · {chapter.path}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
