import { getSection, type SpecWorkspace } from "@t3tools/shared/sakuban";
import { useEffect, useRef } from "react";

import { cn } from "~/lib/utils";
import { SakubanInlineMarkdown, SakubanMarkdown } from "./SakubanMarkdown";

import "./sakubanCanvas.css";

export interface SakubanDocumentViewProps {
  readonly workspace: SpecWorkspace;
  readonly selectedRef: string | null;
  readonly revealKey: string;
  readonly onSelectSection: (ref: string) => void;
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
  revealKey,
  onSelectSection,
}: SakubanDocumentViewProps) {
  const selected = getSection(workspace, selectedRef);
  const revealRef = selected?.ref ?? null;
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM to the section selected via search or wikilink
  useEffect(() => {
    if (revealRef === null) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    sectionRefs.current.get(revealRef)?.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new revealKey scrolls the same section back into view
  }, [sectionRefs, revealRef, revealKey]);

  return (
    <div
      data-sakuban="document"
      className="h-full overflow-y-auto bg-(--sakuban-desk) px-4 py-8 scrollbar-gutter-both sm:px-6"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-10 rounded-xl border border-border/60 bg-card px-6 py-8 shadow-xs sm:px-10 sm:py-10">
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
                const isSelected = section.ref === revealRef;

                return (
                  <article
                    key={section.ref}
                    ref={(node) => {
                      if (node) {
                        sectionRefs.current.set(section.ref, node);
                      } else {
                        sectionRefs.current.delete(section.ref);
                      }
                    }}
                    className={cn(
                      "scroll-my-6 rounded-md px-3 py-2 transition-colors",
                      isSelected && "bg-muted/25",
                    )}
                  >
                    <h2 className={cn("mb-1.5", headingClass(section.level))}>
                      <SakubanInlineMarkdown
                        text={section.title}
                        workspace={workspace}
                        chapterKey={section.chapterKey}
                        onSelectSection={onSelectSection}
                      />
                    </h2>
                    {section.body.trim().length > 0 ? (
                      <SakubanMarkdown
                        text={section.body}
                        workspace={workspace}
                        chapterKey={section.chapterKey}
                        onSelectSection={onSelectSection}
                      />
                    ) : null}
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
