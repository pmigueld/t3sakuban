import {
  buildColumns,
  cardLights,
  columnNeighbor,
  compileContext,
  getAncestors,
  getChildren,
  getSection,
  relocationPlan,
  withChildSlot,
  type CardLight,
  type Placement,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, GripVerticalIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { SakubanSectionEditor } from "./SakubanSectionEditor";

export interface SakubanColumnsCanvasProps {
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

function cardLightClass(light: CardLight | undefined, dimmedByContext: boolean): string {
  if (dimmedByContext) {
    return "border-border/40 bg-background/40 opacity-30 hover:opacity-60";
  }
  switch (light) {
    case "selected":
      return "border-primary/40 border-l-2 border-l-primary bg-card shadow-sm ring-1 ring-inset ring-primary/20";
    case "within":
      return "border-border bg-card/90 text-foreground";
    case "lineage":
      return "border-border/70 bg-card/60 text-foreground/85";
    case "near":
      return "border-border/60 bg-background/80 text-foreground/80";
    default:
      return "border-border/40 bg-background/50 text-muted-foreground opacity-65 hover:opacity-90";
  }
}

export function SakubanColumnsCanvas({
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
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selected = getSection(workspace, selectedRef);
  const ancestors = selected ? getAncestors(workspace, selected) : [];
  const lights = cardLights(workspace, selected?.ref ?? null);
  const baseColumns = buildColumns(workspace);
  const columns = withChildSlot(baseColumns, workspace, selected?.ref ?? null);

  const includedSet =
    contextHighlight && selected
      ? new Set(compileContext(workspace, selected.ref, scope)?.includedRefs ?? [])
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- smooth scroll selected card and its lineage into view
  useEffect(() => {
    if (!selected) return;
    const selectedEl = cardRefs.current.get(selected.ref);
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
    }
  }, [cardRefs, selected]);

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

  const lineageTrail = selected ? [...ancestors, selected] : [];

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      {lineageTrail.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/60 bg-background/80 px-4 py-1.5 text-xs text-muted-foreground">
          {lineageTrail.map((step, index) => (
            <div key={step.ref} className="flex shrink-0 items-center gap-1">
              {index > 0 ? <ChevronRightIcon className="size-3 opacity-50" /> : null}
              <button
                type="button"
                onClick={() => onSelectSection(step.ref)}
                className={`rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground ${
                  step.ref === selected?.ref ? "font-medium text-foreground" : ""
                }`}
              >
                {step.title}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 items-start gap-4 overflow-x-auto overflow-y-hidden px-16 py-6">
        {columns.map((column) => (
          <div
            key={column.depth}
            className="flex h-full w-80 flex-none flex-col gap-4 overflow-y-auto scrollbar-gutter-both pr-1 pb-24"
          >
            {column.groups.map((group) => (
              <div key={group.key} className="flex flex-col gap-2">
                {group.label !== null ? (
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span
                      dir="ltr"
                      className="truncate font-mono text-xs font-medium tracking-tight text-muted-foreground"
                    >
                      {group.label}
                    </span>
                    {group.sections.length === 0 && onAddFirstSection ? (
                      <button
                        type="button"
                        onClick={() => void onAddFirstSection(group.chapterKey)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <PlusIcon className="size-3" />
                        <T>Add section</T>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {group.sections.map((section) => {
                  const isSelected = section.ref === selected?.ref;
                  const isEditing = section.ref === editingRef;
                  const dimmedByContext = includedSet !== null && !includedSet.has(section.ref);
                  const preview = dropPreview?.targetRef === section.ref ? dropPreview : null;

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
                      className="relative flex flex-col gap-1"
                      onDragOver={(event) => handleCardDragOver(event, section)}
                      onDragLeave={() => {
                        if (dropPreview?.targetRef === section.ref) {
                          setDropPreview(null);
                        }
                      }}
                      onDrop={(event) => handleCardDrop(event, section)}
                    >
                      {isSelected && !isEditing && onAddSibling ? (
                        <button
                          type="button"
                          aria-label={gt`Add section above`}
                          onClick={() => void onAddSibling(section.ref, "above")}
                          className="mx-auto -mb-0.5 flex h-4 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
                        >
                          <PlusIcon className="size-2.5" />
                        </button>
                      ) : null}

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
                          onClick={() => onSelectSection(section.ref)}
                          onDoubleClick={() => onStartEdit(section.ref)}
                          className={`group relative rounded-lg border p-3 text-left transition-all ${cardLightClass(
                            lights.get(section.ref),
                            dimmedByContext,
                          )} ${
                            preview?.placement === "child"
                              ? preview.allowed
                                ? "ring-2 ring-inset ring-primary"
                                : "ring-2 ring-inset ring-destructive"
                              : ""
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              {onRelocateCard ? (
                                <span
                                  draggable
                                  onDragStart={(event) => {
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData("text/plain", section.ref);
                                    setDraggingRef(section.ref);
                                  }}
                                  onDragEnd={() => {
                                    setDraggingRef(null);
                                    setDropPreview(null);
                                  }}
                                  className="cursor-grab text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing"
                                  aria-label={gt`Drag to move or reparent`}
                                >
                                  <GripVerticalIcon className="size-3.5" />
                                </span>
                              ) : null}
                              <h3 className="truncate text-sm font-semibold leading-snug">
                                {section.title}
                              </h3>
                            </div>
                            {renderCardMeta ? (
                              <div className="shrink-0">{renderCardMeta(section, isSelected)}</div>
                            ) : null}
                          </div>

                          {section.body.trim().length > 0 ? (
                            <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                              {section.body.trim()}
                            </p>
                          ) : null}

                          {renderCardFooter ? renderCardFooter(section, isSelected) : null}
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
                        <div className="mt-1">{renderCardPopover(section)}</div>
                      ) : null}

                      {isSelected && !isEditing && onAddSibling ? (
                        <button
                          type="button"
                          aria-label={gt`Add section below`}
                          onClick={() => void onAddSibling(section.ref, "below")}
                          className="mx-auto -mt-0.5 flex h-4 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
                        >
                          <PlusIcon className="size-2.5" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}

                {group.slot && onAddChild ? (
                  <button
                    type="button"
                    onClick={() => void onAddChild(group.slot!)}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:bg-accent/40 hover:text-foreground"
                  >
                    <PlusIcon className="size-3.5" />
                    <T>Add subsection</T>
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
