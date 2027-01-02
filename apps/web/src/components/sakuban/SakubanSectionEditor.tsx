import {
  artifactWikilinkTarget,
  type Section,
  type SpecArtifactKind,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, useGT } from "gt-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { cn, isMacPlatform } from "~/lib/utils";

export interface SakubanSectionEditorProps {
  readonly section: Section;
  readonly workspace: SpecWorkspace;
  readonly saving?: boolean;
  readonly titleClassName?: string | undefined;
  readonly onSave: (title: string, body: string) => void | Promise<unknown>;
  readonly onCancel: () => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

function activeWikilinkQuery(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const open = before.lastIndexOf("[[");
  if (open === -1) return null;
  const fragment = before.slice(open + 2);
  if (fragment.includes("]]") || fragment.includes("\n")) return null;
  return { start: open, query: fragment };
}

const MAX_SUGGESTIONS = 6;
/** Kept for diagrams and statecharts when sections alone would fill the list. */
const ARTIFACT_SUGGESTIONS = 3;

interface WikilinkSuggestion {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly link: string;
  readonly artifactKind: SpecArtifactKind | null;
}

function suggestWikilinks(
  workspace: SpecWorkspace,
  ownRef: string,
  rawQuery: string,
): WikilinkSuggestion[] {
  const query = rawQuery.trim().toLowerCase();
  const matches = (...names: string[]) => names.some((name) => name.toLowerCase().includes(query));
  const artifacts = workspace.artifacts
    .map((artifact) => ({ artifact, target: artifactWikilinkTarget(workspace, artifact) }))
    .filter(({ artifact, target }) => matches(artifact.name, target, artifact.path));
  const sections = workspace.sections
    .filter((section) => section.ref !== ownRef && matches(section.title, section.ref))
    .slice(0, MAX_SUGGESTIONS - Math.min(artifacts.length, ARTIFACT_SUGGESTIONS));
  return [
    ...sections.map((section): WikilinkSuggestion => ({
      key: section.ref,
      title: section.title,
      detail: section.ref,
      link: `[[${section.ref}|${section.title}]]`,
      artifactKind: null,
    })),
    ...artifacts
      .slice(0, MAX_SUGGESTIONS - sections.length)
      .map(({ artifact, target }): WikilinkSuggestion => ({
        key: `${artifact.kind}:${artifact.path}`,
        title: artifact.name,
        detail: artifact.path,
        link: `[[${target}|${artifact.name}]]`,
        artifactKind: artifact.kind,
      })),
  ];
}

export function SakubanSectionEditor({
  section,
  workspace,
  saving = false,
  titleClassName,
  onSave,
  onCancel,
  onDirtyChange,
}: SakubanSectionEditorProps) {
  const gt = useGT();
  const suggestionsListboxId = useId();
  const [title, setTitle] = useState(section.title);
  const [body, setBody] = useState(section.body);
  const [cursorPos, setCursorPos] = useState(0);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const titleRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const isDirty = title !== section.title || body !== section.body;
  const isMac = isMacPlatform(navigator.platform);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the parent page when editor dirty state changes so navigation and Escape guards can protect unsaved edits
  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [isDirty, onDirtyChange]);

  const resizeBody = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 96)}px`;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus and size body editor on mount
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 96)}px`;
    el.focus();
  }, []);

  const wikilink = activeWikilinkQuery(body, cursorPos);
  const suggestions = wikilink ? suggestWikilinks(workspace, section.ref, wikilink.query) : [];
  const activeSuggestionIdx =
    suggestions.length > 0 ? Math.min(highlightIdx, suggestions.length - 1) : 0;

  const insertWikilink = ({ link }: WikilinkSuggestion) => {
    if (!wikilink) return;
    const before = body.slice(0, wikilink.start);
    const after = body.slice(cursorPos);
    const next = `${before}${link}${after}`;
    const nextCursor = before.length + link.length;
    setBody(next);
    setCursorPos(nextCursor);
    setHighlightIdx(0);
    requestAnimationFrame(() => {
      const el = bodyRef.current;
      if (!el) return;
      resizeBody(el);
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const requestClose = () => {
    if (!isDirty) {
      onCancel();
      return;
    }
    if (confirmDiscard) {
      onCancel();
      return;
    }
    setConfirmDiscard(true);
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (saving) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void onSave(title, body);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      bodyRef.current?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      requestClose();
    }
  };

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (saving) return;
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightIdx((activeSuggestionIdx + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightIdx((activeSuggestionIdx - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const picked = suggestions[activeSuggestionIdx] ?? suggestions[0];
        if (picked) {
          event.preventDefault();
          insertWikilink(picked);
          return;
        }
      }
    }

    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void onSave(title, body);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      requestClose();
    }
  };

  return (
    <div className="flex flex-col gap-2" onClick={(event) => event.stopPropagation()}>
      <input
        dir="auto"
        aria-label={gt`Section title`}
        ref={titleRef}
        type="text"
        value={title}
        disabled={saving}
        onChange={(event) => {
          setTitle(event.target.value);
          setConfirmDiscard(false);
        }}
        onKeyDown={handleTitleKeyDown}
        placeholder={gt`Section title`}
        className={cn(
          "w-full border-b border-transparent bg-transparent pb-0.5 text-foreground caret-primary outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/40 focus-visible:outline-hidden",
          titleClassName ?? "text-base leading-snug font-semibold",
        )}
      />
      <div className="relative">
        <textarea
          dir="auto"
          aria-label={gt`Section body`}
          aria-controls={suggestions.length > 0 ? suggestionsListboxId : undefined}
          aria-activedescendant={
            suggestions.length > 0
              ? `${suggestionsListboxId}-option-${activeSuggestionIdx}`
              : undefined
          }
          ref={bodyRef}
          value={body}
          disabled={saving}
          onChange={(event) => {
            setBody(event.target.value);
            setCursorPos(event.target.selectionStart ?? event.target.value.length);
            setHighlightIdx(0);
            setConfirmDiscard(false);
            resizeBody(event.currentTarget);
          }}
          onSelect={(event) => {
            setCursorPos(event.currentTarget.selectionStart ?? 0);
          }}
          onKeyDown={handleBodyKeyDown}
          placeholder={gt`Write specification prose... Type [[ to link a section, diagram, or statechart.`}
          rows={4}
          className="w-full resize-none bg-transparent font-mono text-xs leading-relaxed text-foreground/90 caret-primary outline-none placeholder:text-muted-foreground/50 focus-visible:outline-hidden"
        />
        {suggestions.length > 0 ? (
          <div
            id={suggestionsListboxId}
            role="listbox"
            aria-label={gt`Link suggestions`}
            className="absolute right-0 left-0 z-20 mt-1 max-h-48 overflow-y-auto rounded-md border border-border bg-(--sakuban-paper-active) p-1 shadow-lg"
          >
            {suggestions.map((candidate, index) => (
              <button
                key={candidate.key}
                id={`${suggestionsListboxId}-option-${index}`}
                type="button"
                role="option"
                aria-selected={index === activeSuggestionIdx}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertWikilink(candidate)}
                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-start text-xs text-foreground ${
                  index === activeSuggestionIdx ? "bg-foreground/10" : "hover:bg-foreground/5"
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span dir="auto" className="truncate font-medium">
                    {candidate.title}
                  </span>
                  {candidate.artifactKind === null ? null : (
                    <Badge size="sm" variant="secondary">
                      {candidate.artifactKind === "diagram" ? <T>Diagram</T> : <T>Statechart</T>}
                    </Badge>
                  )}
                </span>
                <span
                  dir="ltr"
                  className="max-w-1/2 shrink-0 truncate font-mono text-2xs text-muted-foreground"
                >
                  {candidate.detail}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
          {confirmDiscard ? (
            <T>Unsaved changes. Press Esc again to discard.</T>
          ) : (
            <>
              <Kbd>{isMac ? "⌘↵" : "Ctrl+↵"}</Kbd>
              <T>save</T>
              <span aria-hidden>·</span>
              <Kbd>Esc</Kbd>
              <T>cancel</T>
            </>
          )}
        </span>
        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="ghost" onClick={requestClose} disabled={saving}>
            <T>Cancel</T>
          </Button>
          <Button
            size="xs"
            variant="default"
            onClick={() => void onSave(title, body)}
            disabled={saving}
          >
            {saving ? <T>Saving…</T> : <T>Save</T>}
          </Button>
        </div>
      </div>
    </div>
  );
}
