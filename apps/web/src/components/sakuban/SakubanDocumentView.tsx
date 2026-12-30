import {
  cardLights,
  compileContext,
  getSection,
  resolveStoredRef,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { SakubanSectionEditor } from "./SakubanSectionEditor";

export interface SakubanDocumentViewProps {
  readonly workspace: SpecWorkspace;
  readonly selectedRef: string | null;
  readonly editingRef: string | null;
  readonly scope: RunScope;
  readonly contextHighlight: boolean;
  readonly saving?: boolean;
  readonly onSelectSection: (ref: string) => void;
  readonly onStartEdit: (ref: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveSection: (ref: string, title: string, body: string) => void | Promise<unknown>;
  readonly renderSectionMeta?: (section: Section, isSelected: boolean) => ReactNode;
}

function renderInlineTokens(
  text: string,
  workspace: SpecWorkspace,
  onSelectSection: (ref: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\[\[([^\]]+)\]\]|`([^`]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = pattern.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      const raw = match[1];
      const pipe = raw.indexOf("|");
      const targetStr = (pipe === -1 ? raw : raw.slice(0, pipe)).trim();
      const label = (pipe === -1 ? raw : raw.slice(pipe + 1)).trim() || targetStr;
      const resolved = resolveStoredRef(workspace, targetStr);
      if (resolved) {
        nodes.push(
          <button
            key={`${match.index}:${resolved.ref}`}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onSelectSection(resolved.ref);
            }}
            className="rounded bg-primary/10 px-1 py-0.5 font-medium text-primary underline-offset-2 hover:underline"
          >
            {label}
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={`${match.index}:broken`}
            className="rounded bg-muted px-1 py-0.5 text-muted-foreground"
          >
            {label}
          </span>,
        );
      }
    } else if (match[2] !== undefined) {
      nodes.push(
        <code
          key={`${match.index}:code`}
          className="rounded bg-muted px-1 py-0.5 font-mono text-xs"
        >
          {match[2]}
        </code>,
      );
    }
    lastIndex = match.index + match[0].length;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderSafeMarkdownBlocks(
  body: string,
  workspace: SpecWorkspace,
  onSelectSection: (ref: string) => void,
): ReactNode {
  const lines = body.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 p-3 font-mono text-xs leading-relaxed"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ readonly line: number; readonly text: string }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? "")) {
        items.push({ line: i, text: (lines[i] ?? "").replace(/^\s*[-*+]\s+/, "") });
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
          {items.map((item) => (
            <li key={item.line}>{renderInlineTokens(item.text, workspace, onSelectSection)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim().length > 0 &&
      !(lines[i] ?? "").trim().startsWith("```") &&
      !/^\s*[-*+]\s+/.test(lines[i] ?? "")
    ) {
      paragraph.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="text-sm leading-relaxed text-foreground/90">
        {renderInlineTokens(paragraph.join(" "), workspace, onSelectSection)}
      </p>,
    );
  }

  return <div className="space-y-2.5">{blocks}</div>;
}

function headingClass(level: number): string {
  switch (level) {
    case 1:
      return "text-xl font-semibold tracking-tight";
    case 2:
      return "text-lg font-semibold tracking-tight";
    case 3:
      return "text-base font-semibold";
    default:
      return "text-sm font-semibold";
  }
}

export function SakubanDocumentView({
  workspace,
  selectedRef,
  editingRef,
  scope,
  contextHighlight,
  saving = false,
  onSelectSection,
  onStartEdit,
  onCancelEdit,
  onSaveSection,
  renderSectionMeta,
}: SakubanDocumentViewProps) {
  const selected = getSection(workspace, selectedRef);
  const lights = cardLights(workspace, selected?.ref ?? null);
  const includedSet =
    contextHighlight && selected
      ? new Set(compileContext(workspace, selected.ref, scope)?.includedRefs ?? [])
      : null;

  return (
    <div className="h-full overflow-y-auto scrollbar-gutter-both px-6 py-8">
      <div className="mx-auto flex max-w-3xl flex-col gap-10 pb-24">
        {workspace.chapters.map((chapter) => (
          <section key={chapter.key} className="flex flex-col gap-5">
            <div className="flex items-center gap-3 border-b border-border/70 pb-2">
              <span dir="ltr" className="font-mono text-xs font-medium text-muted-foreground">
                {chapter.path}
              </span>
            </div>

            {chapter.preamble.trim().length > 0 ? (
              <div className="pl-4 text-sm text-muted-foreground">
                {renderSafeMarkdownBlocks(chapter.preamble, workspace, onSelectSection)}
              </div>
            ) : null}

            <div className="flex flex-col gap-4">
              {chapter.sections.map((section) => {
                const isSelected = section.ref === selected?.ref;
                const isEditing = section.ref === editingRef;
                const light = lights.get(section.ref);
                const dimmed = includedSet !== null && !includedSet.has(section.ref);

                if (isEditing) {
                  return (
                    <SakubanSectionEditor
                      key={section.ref}
                      section={section}
                      workspace={workspace}
                      saving={saving}
                      onSave={(title, body) => onSaveSection(section.ref, title, body)}
                      onCancel={onCancelEdit}
                    />
                  );
                }

                const borderAccent = isSelected
                  ? "border-l-primary bg-card/70"
                  : light === "within" || light === "lineage"
                    ? "border-l-primary/35"
                    : "border-l-transparent hover:border-l-border";

                return (
                  <article
                    key={section.ref}
                    onClick={() => onSelectSection(section.ref)}
                    onDoubleClick={() => onStartEdit(section.ref)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        onStartEdit(section.ref);
                      }
                    }}
                    tabIndex={0}
                    className={`cursor-pointer rounded-r-lg border-l-2 py-2 pr-3 pl-4 transition-all outline-none ${borderAccent} ${
                      dimmed ? "opacity-30" : ""
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <h2 className={headingClass(section.level)}>{section.title}</h2>
                      {renderSectionMeta ? (
                        <div className="shrink-0">{renderSectionMeta(section, isSelected)}</div>
                      ) : null}
                    </div>
                    {section.body.trim().length > 0 ? (
                      renderSafeMarkdownBlocks(section.body, workspace, onSelectSection)
                    ) : (
                      <p className="text-xs italic text-muted-foreground/70">
                        <T>Double-click or press Enter to write prose…</T>
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
