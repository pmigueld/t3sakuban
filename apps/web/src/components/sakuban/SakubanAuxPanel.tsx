import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { observeResize } from "~/lib/observeResize";

const DEFAULT_WIDTH = 480;
const DEFAULT_MIN_WIDTH = 320;
const DEFAULT_MAX_WIDTH = 640;
const CONTENT_MIN_WIDTH = 320;

export interface SakubanAuxPanelProps {
  readonly ariaLabel: string;
  readonly defaultWidth?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly storageKey?: string;
  readonly children: ReactNode;
}

export function SakubanAuxPanel({
  ariaLabel,
  defaultWidth = DEFAULT_WIDTH,
  minWidth = DEFAULT_MIN_WIDTH,
  maxWidth = DEFAULT_MAX_WIDTH,
  storageKey = "t3code.sakubanAuxPanelWidth",
  children,
}: SakubanAuxPanelProps) {
  const gt = useGT();
  const [effectiveMaxWidth, setEffectiveMaxWidth] = useState(maxWidth);
  const [responsiveDefaultWidth, setResponsiveDefaultWidth] = useState(defaultWidth);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey,
    defaultWidth: responsiveDefaultWidth,
    minWidth,
    maxWidth: effectiveMaxWidth,
    edge: "left",
  });

  return (
    <aside
      ref={(host) => {
        const row = host?.parentElement;
        if (!row) return;
        const measure = () => {
          const availableWidth = Math.max(minWidth, row.clientWidth - CONTENT_MIN_WIDTH);
          const nextMax = Math.max(minWidth, Math.min(maxWidth, availableWidth));
          const nextDefault = Math.max(minWidth, Math.min(defaultWidth, nextMax));
          setEffectiveMaxWidth(nextMax);
          setResponsiveDefaultWidth(nextDefault);
        };
        measure();
        return observeResize(row, measure);
      }}
      data-sakuban="aux-panel"
      aria-label={ariaLabel}
      className="relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-border/60 bg-background max-md:absolute max-md:inset-0 max-md:z-30 max-md:w-full! max-md:border-l-0"
      style={
        {
          [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
          width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
        } as CSSProperties
      }
    >
      <RightPanelResizeHandle
        side="left"
        className="max-md:hidden"
        handlers={handlers}
        label={gt`Resize panel`}
        tabIndex={0}
        aria-valuenow={width}
        aria-valuemin={minWidth}
        aria-valuemax={effectiveMaxWidth}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          let nextWidth: number;
          switch (event.key) {
            case "ArrowLeft":
              nextWidth = width + 16;
              break;
            case "ArrowRight":
              nextWidth = width - 16;
              break;
            case "Home":
              nextWidth = minWidth;
              break;
            case "End":
              nextWidth = effectiveMaxWidth;
              break;
            default:
              return;
          }
          event.preventDefault();
          event.stopPropagation();
          setWidth(nextWidth);
        }}
      />
      {children}
    </aside>
  );
}
