import {
  cardLights,
  compileContext,
  getSection,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { SakubanInlineMarkdown, SakubanMarkdown } from "./SakubanMarkdown";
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
              <div className="pl-4 italic text-muted-foreground">
                <SakubanMarkdown
                  text={chapter.preamble}
                  workspace={workspace}
                  chapterKey={chapter.key}
                  onSelectSection={onSelectSection}
                />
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
                      <h2 className={headingClass(section.level)}>
                        <SakubanInlineMarkdown
                          text={section.title}
                          workspace={workspace}
                          chapterKey={section.chapterKey}
                          onSelectSection={onSelectSection}
                        />
                      </h2>
                      {renderSectionMeta ? (
                        <div className="shrink-0">{renderSectionMeta(section, isSelected)}</div>
                      ) : null}
                    </div>
                    {section.body.trim().length > 0 ? (
                      <SakubanMarkdown
                        text={section.body}
                        workspace={workspace}
                        chapterKey={section.chapterKey}
                        onSelectSection={onSelectSection}
                      />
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
