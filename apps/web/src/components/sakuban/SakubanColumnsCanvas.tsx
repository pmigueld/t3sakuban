import {
  alignmentTargets,
  buildColumns,
  cardLights,
  columnNeighbor,
  compileContext,
  getAncestors,
  getChildren,
  getSection,
  relocationPlan,
  withChildSlot,
  type Placement,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, GripVerticalIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { observeResize } from "~/lib/observeResize";

import { SakubanInlineMarkdown, SakubanMarkdown } from "./SakubanMarkdown";
import { SakubanSectionEditor } from "./SakubanSectionEditor";

import "./sakubanCanvas.css";

export interface SakubanColumnsCanvasProps {
  readonly workspace: SpecWorkspace;
  readonly selectedRef: string | null;
  readonly editingRef: string | null;
  readonly scope: RunScope;
  readonly contextHighlight: boolean;
  readonly saving?: boolean;
  readonly revealKey?: string;
  readonly showTrail?: boolean;
  readonly onSelectSection: (ref: string) => void;
  readonly onStartEdit: (ref: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveSection: (ref: string, title: string, body: string) => void | Promise<unknown>;
  readonly onAddSibling?: (ref: string, position: "above" | "below") => void | Promise<unknown>;
  readonly onAddChild?: (ref: string) => void | Promise<unknown>;
  readonly onAddFirstSection?: (chapterKey: string) => void | Promise<unknown>;
  readonly onMoveSibling?: (ref: string, dir: "up" | "down") => void | Promise<unknown>;
  readonly onRelocateCard?: (
    fromRef: string,
    targetRef: string,
    placement: Placement,
  ) => void | Promise<unknown>;
  readonly onUndo?: () => void | Promise<unknown>;
  readonly onRedo?: () => void | Promise<unknown>;
  readonly onRequestRun?: (section: Section) => void;
  readonly onToggleContextHighlight?: () => void;
  readonly renderCardMeta?: (section: Section, isSelected: boolean) => ReactNode;
  readonly renderCardFooter?: (section: Section, isSelected: boolean) => ReactNode;
  readonly renderCardPopover?: (section: Section) => ReactNode;
}

interface DropPreview {
  readonly targetRef: string;
  readonly placement: Placement;
  readonly allowed: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
    return true;
  }
  return target.closest('[role="dialog"], [role="menu"], [role="listbox"]') !== null;
}

function scrollColumnToRange(
  colEl: HTMLDivElement,
  minTop: number,
  maxBottom: number,
  behavior: ScrollBehavior,
): void {
  const fits = maxBottom - minTop <= colEl.clientHeight - 24;
  const top = Math.max(0, fits ? (minTop + maxBottom) / 2 - colEl.clientHeight / 2 : minTop - 16);
  colEl.scrollTo({ top, behavior });
}

export function SakubanColumnsCanvas({
  workspace,
  selectedRef,
  editingRef,
  scope,
  contextHighlight,
  saving = false,
  revealKey,
  showTrail = true,
  onSelectSection,
  onStartEdit,
  onCancelEdit,
  onSaveSection,
  onAddSibling,
  onAddChild,
  onAddFirstSection,
  onMoveSibling,
  onRelocateCard,
  onUndo,
  onRedo,
  onRequestRun,
  onToggleContextHighlight,
  renderCardMeta,
  renderCardFooter,
  renderCardPopover,
}: SakubanColumnsCanvasProps) {
  const gt = useGT();
  const [draggingRef, setDraggingRef] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const [resizeTick, setResizeTick] = useState(0);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const colRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const slotRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const settledRef = useRef(false);

  const selected = getSection(workspace, selectedRef);
  const ancestors = selected ? getAncestors(workspace, selected) : [];
  const lights = cardLights(workspace, selected?.ref ?? null);
  const baseColumns = buildColumns(workspace);
  const columns = withChildSlot(baseColumns, workspace, selected?.ref ?? null);

  const includedSet =
    contextHighlight && selected
      ? new Set(compileContext(workspace, selected.ref, scope)?.includedRefs ?? [])
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-align Miller columns when the canvas viewport resizes
  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    return observeResize(canvasEl, () => {
      setResizeTick((tick) => tick + 1);
    });
  }, []);

  const alignKey = `${editingRef ?? ""}:${revealKey ?? ""}:${resizeTick}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Gingko Writer lineage alignment across all columns and horizontal centering
  useLayoutEffect(() => {
    if (alignKey.length === 0) return;
    const canvasEl = canvasRef.current;
    const targets = alignmentTargets(workspace, selected?.ref ?? null);
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior =
      settledRef.current && !prefersReducedMotion ? "smooth" : "auto";
    settledRef.current = true;

    for (const column of columns) {
      const colEl = colRefs.current.get(column.depth);
      if (!colEl) continue;
      const colRect = colEl.getBoundingClientRect();
      const targetRefs = targets.get(column.depth);

      if (targetRefs && targetRefs.length > 0) {
        let minTop = Number.POSITIVE_INFINITY;
        let maxBottom = Number.NEGATIVE_INFINITY;
        for (const ref of targetRefs) {
          const cardEl = cardRefs.current.get(ref);
          if (!cardEl) continue;
          const rect = cardEl.getBoundingClientRect();
          const top = rect.top - colRect.top + colEl.scrollTop;
          const bottom = rect.bottom - colRect.top + colEl.scrollTop;
          if (top < minTop) minTop = top;
          if (bottom > maxBottom) maxBottom = bottom;
        }
        if (minTop <= maxBottom) {
          scrollColumnToRange(colEl, minTop, maxBottom, behavior);
        }
      } else {
        const slotEl = slotRefs.current.get(column.depth);
        if (slotEl) {
          const rect = slotEl.getBoundingClientRect();
          const top = rect.top - colRect.top + colEl.scrollTop;
          const bottom = rect.bottom - colRect.top + colEl.scrollTop;
          scrollColumnToRange(colEl, top, bottom, behavior);
        }
      }
    }

    if (canvasEl && selected) {
      const own = colRefs.current.get(selected.depth);
      if (own) {
        canvasEl.scrollTo({
          left: Math.max(0, own.offsetLeft - (canvasEl.clientWidth - own.offsetWidth) / 2),
          behavior,
        });
      }
    }
  }, [workspace, selected, alignKey, columns, colRefs, cardRefs, slotRefs]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target)) return;

    const mod = event.metaKey || event.ctrlKey;

    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) {
        void onRedo?.();
      } else {
        void onUndo?.();
      }
      return;
    }

    if (event.key === "Escape") {
      if (editingRef !== null) {
        event.preventDefault();
        onCancelEdit();
      } else if (contextHighlight) {
        event.preventDefault();
        onToggleContextHighlight?.();
      }
      return;
    }

    if (!selected) return;

    if (mod && event.key === "Enter") {
      event.preventDefault();
      void onAddSibling?.(selected.ref, event.shiftKey ? "above" : "below");
      return;
    }

    if (mod && event.key === "ArrowRight") {
      event.preventDefault();
      void onAddChild?.(selected.ref);
      return;
    }

    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      void onMoveSibling?.(selected.ref, event.key === "ArrowUp" ? "up" : "down");
      return;
    }

    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault();
      const next = columnNeighbor(workspace, selected.ref, "down");
      if (next) onSelectSection(next);
      return;
    }

    if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault();
      const prev = columnNeighbor(workspace, selected.ref, "up");
      if (prev) onSelectSection(prev);
      return;
    }

    if (event.key === "ArrowLeft" || event.key === "h") {
      event.preventDefault();
      const parent = ancestors[ancestors.length - 1];
      if (parent) onSelectSection(parent.ref);
      return;
    }

    if (event.key === "ArrowRight" || event.key === "l") {
      event.preventDefault();
      const children = getChildren(workspace, selected);
      if (children[0]) onSelectSection(children[0].ref);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      onStartEdit(selected.ref);
      return;
    }

    if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      onRequestRun?.(selected);
      return;
    }

    if (event.key === "x" || event.key === "X") {
      event.preventDefault();
      onToggleContextHighlight?.();
    }
  };

  const computeDropPlacement = (event: DragEvent<HTMLDivElement>): Placement => {
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = (event.clientX - rect.left) / Math.max(rect.width, 1);
    const relY = (event.clientY - rect.top) / Math.max(rect.height, 1);
    if (relX > 0.72) return "child";
    return relY < 0.5 ? "before" : "after";
  };

  const handleCardDragOver = (event: DragEvent<HTMLDivElement>, target: Section) => {
    if (!draggingRef || draggingRef === target.ref || !onRelocateCard) return;
    event.preventDefault();
    const placement = computeDropPlacement(event);
    const fromSection = getSection(workspace, draggingRef);
    const fromChapter = fromSection
      ? workspace.chapters.find((c) => c.key === fromSection.chapterKey)
      : null;
    const targetChapter = workspace.chapters.find((c) => c.key === target.chapterKey);
    const plan =
      fromSection && fromChapter && targetChapter && fromChapter.path === targetChapter.path
        ? relocationPlan(fromChapter, fromSection, target, placement)
        : { refused: "unsafe" as const };
    setDropPreview({
      targetRef: target.ref,
      placement,
      allowed: !("refused" in plan),
    });
  };

  const handleCardDrop = (event: DragEvent<HTMLDivElement>, target: Section) => {
    event.preventDefault();
    const sourceRef = draggingRef;
    const preview = dropPreview;
    setDraggingRef(null);
    setDropPreview(null);
    if (!sourceRef || !preview || !preview.allowed || sourceRef === target.ref) return;
    void onRelocateCard?.(sourceRef, target.ref, preview.placement);
  };

  const handleCardClick = (sectionRef: string) => {
    const selectionText = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
    if (selectionText && selectionText.length > 0) return;
    onSelectSection(sectionRef);
  };

  const lineageTrail = selected ? [...ancestors, selected] : [];

  return (
    <div tabIndex={0} onKeyDown={handleKeyDown} data-sakuban="canvas-frame" className="h-full">
      {showTrail && lineageTrail.length > 0 ? (
        <div data-sakuban="trail-strip">
          <nav aria-label={gt`Section lineage`} data-sakuban="trail">
            {lineageTrail.map((step, index) => (
              <div key={step.ref} className="flex shrink-0 items-center gap-0.5">
                {index > 0 ? <ChevronRightIcon className="size-3 opacity-50" /> : null}
                <button
                  type="button"
                  onClick={() => onSelectSection(step.ref)}
                  className={`rounded-full px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                    step.ref === selected?.ref ? "font-medium text-foreground" : ""
                  }`}
                >
                  {step.title}
                </button>
              </div>
            ))}
          </nav>
        </div>
      ) : null}

      <div ref={canvasRef} data-sakuban="canvas">
        {columns.map((column) => (
          <div
            key={column.depth}
            ref={(node) => {
              if (node) {
                colRefs.current.set(column.depth, node);
              } else {
                colRefs.current.delete(column.depth);
              }
            }}
            data-sakuban="col"
          >
            {column.groups.map((group) => {
              const hasPreamble = group.preamble !== null && group.preamble.trim().length > 0;

              return (
                <div key={group.key} data-sakuban="group">
                  {group.label !== null ? (
                    <div data-sakuban="group-label">
                      <span dir="ltr" className="truncate">
                        {group.label}
                      </span>
                      {group.sections.length === 0 && onAddFirstSection ? (
                        <button
                          type="button"
                          onClick={() => void onAddFirstSection(group.chapterKey)}
                          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-sans text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        >
                          <PlusIcon className="size-3" />
                          <T>Add section</T>
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {hasPreamble ? (
                    <div
                      data-sakuban="card-wrap"
                      data-first="true"
                      data-last={group.sections.length === 0 ? "true" : undefined}
                    >
                      <div data-sakuban="card" data-preamble="true" data-light="near">
                        <SakubanMarkdown
                          text={group.preamble ?? ""}
                          workspace={workspace}
                          chapterKey={group.chapterKey}
                          onSelectSection={onSelectSection}
                        />
                      </div>
                    </div>
                  ) : null}

                  {group.sections.map((section, index) => {
                    const isSelected = section.ref === selected?.ref;
                    const isEditing = section.ref === editingRef;
                    const isFirst = index === 0 && !hasPreamble;
                    const isLast = index === group.sections.length - 1;
                    const dimmedByContext = includedSet !== null && !includedSet.has(section.ref);
                    const preview = dropPreview?.targetRef === section.ref ? dropPreview : null;
                    const light = lights.get(section.ref) ?? "far";

                    return (
                      <div
                        key={section.ref}
                        ref={(node) => {
                          if (node) {
                            cardRefs.current.set(section.ref, node);
                          } else {
                            cardRefs.current.delete(section.ref);
                          }
                        }}
                        data-sakuban="card-wrap"
                        data-first={isFirst ? "true" : undefined}
                        data-last={isLast ? "true" : undefined}
                        onDragOver={(event) => handleCardDragOver(event, section)}
                        onDragLeave={() => {
                          if (dropPreview?.targetRef === section.ref) {
                            setDropPreview(null);
                          }
                        }}
                        onDrop={(event) => handleCardDrop(event, section)}
                      >
                        {preview?.placement === "before" ? (
                          <div
                            className={`h-0.5 rounded-full ${
                              preview.allowed ? "bg-primary" : "bg-destructive"
                            }`}
                          />
                        ) : null}

                        {isEditing ? (
                          <SakubanSectionEditor
                            section={section}
                            workspace={workspace}
                            saving={saving}
                            onSave={(title, body) => onSaveSection(section.ref, title, body)}
                            onCancel={onCancelEdit}
                          />
                        ) : (
                          <div
                            role="button"
                            tabIndex={-1}
                            data-sakuban="card"
                            data-light={light}
                            data-dim={dimmedByContext ? "true" : undefined}
                            onClick={() => handleCardClick(section.ref)}
                            onDoubleClick={() => onStartEdit(section.ref)}
                            className={`group text-left ${
                              preview?.placement === "child"
                                ? preview.allowed
                                  ? "ring-2 ring-inset ring-primary"
                                  : "ring-2 ring-inset ring-destructive"
                                : ""
                            }`}
                          >
                            {isSelected && !isEditing && onAddSibling ? (
                              <button
                                type="button"
                                aria-label={gt`Add section above`}
                                data-sakuban="card-add"
                                data-position="above"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void onAddSibling(section.ref, "above");
                                }}
                                className="focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              >
                                <PlusIcon className="size-3" />
                              </button>
                            ) : null}

                            {onRelocateCard ? (
                              <span
                                draggable
                                data-sakuban="card-grip"
                                onDragStart={(event) => {
                                  event.dataTransfer.effectAllowed = "move";
                                  event.dataTransfer.setData("text/plain", section.ref);
                                  setDraggingRef(section.ref);
                                }}
                                onDragEnd={() => {
                                  setDraggingRef(null);
                                  setDropPreview(null);
                                }}
                                className="active:cursor-grabbing"
                                aria-label={gt`Drag to move or reparent`}
                              >
                                <GripVerticalIcon className="size-3.5" />
                              </span>
                            ) : null}

                            <div className="flex items-start justify-between gap-2">
                              <h3 className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                                <SakubanInlineMarkdown
                                  text={section.title}
                                  workspace={workspace}
                                  chapterKey={section.chapterKey}
                                  onSelectSection={onSelectSection}
                                />
                              </h3>
                              {renderCardMeta ? (
                                <div className="shrink-0">
                                  {renderCardMeta(section, isSelected)}
                                </div>
                              ) : null}
                            </div>

                            {isSelected && !isEditing ? (
                              <div className="mt-1 flex items-center justify-end gap-2.5 text-2xs text-muted-foreground/75">
                                <span className="inline-flex items-center gap-1">
                                  <kbd className="rounded border border-border/80 bg-muted/50 px-1 py-px font-mono text-2xs">
                                    Enter
                                  </kbd>{" "}
                                  <T>Edit</T>
                                </span>
                                {onRequestRun ? (
                                  <span className="inline-flex items-center gap-1">
                                    <kbd className="rounded border border-border/80 bg-muted/50 px-1 py-px font-mono text-2xs">
                                      R
                                    </kbd>{" "}
                                    <T>Run</T>
                                  </span>
                                ) : null}
                              </div>
                            ) : null}

                            {section.body.trim().length > 0 ? (
                              <SakubanMarkdown
                                text={section.body}
                                workspace={workspace}
                                chapterKey={section.chapterKey}
                                onSelectSection={onSelectSection}
                                className="mt-2"
                              />
                            ) : null}

                            {renderCardFooter ? renderCardFooter(section, isSelected) : null}

                            {isSelected && !isEditing && onAddSibling ? (
                              <button
                                type="button"
                                aria-label={gt`Add section below`}
                                data-sakuban="card-add"
                                data-position="below"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void onAddSibling(section.ref, "below");
                                }}
                                className="focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              >
                                <PlusIcon className="size-3" />
                              </button>
                            ) : null}
                          </div>
                        )}

                        {preview?.placement === "after" ? (
                          <div
                            className={`h-0.5 rounded-full ${
                              preview.allowed ? "bg-primary" : "bg-destructive"
                            }`}
                          />
                        ) : null}

                        {isSelected && renderCardPopover ? (
                          <div className="mt-2">{renderCardPopover(section)}</div>
                        ) : null}
                      </div>
                    );
                  })}

                  {group.slot && onAddChild ? (
                    <button
                      type="button"
                      ref={(node) => {
                        if (node) {
                          slotRefs.current.set(column.depth, node);
                        } else {
                          slotRefs.current.delete(column.depth);
                        }
                      }}
                      data-sakuban="slot"
                      onClick={() => void onAddChild(group.slot!)}
                      className="focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <PlusIcon className="size-3.5" />
                        <T>Add a subsection</T>
                      </span>
                      <kbd className="font-mono text-xs opacity-60">⌘→</kbd>
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
