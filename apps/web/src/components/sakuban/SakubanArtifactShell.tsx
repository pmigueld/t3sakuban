import { T } from "gt-react";
import { AlertTriangleIcon, ArrowLeftIcon, CheckIcon, CopyIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { FileExplorerPane } from "~/components/files/FileExplorerPane";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { Spinner } from "~/components/ui/spinner";
import { cn, isMacPlatform } from "~/lib/utils";

export type SakubanArtifactSaveStatus =
  | "loading"
  | "error"
  | "clean"
  | "dirty"
  | "saving"
  | "conflict"
  | "invalid";

function SakubanArtifactStatusBadge({ status }: { readonly status: SakubanArtifactSaveStatus }) {
  switch (status) {
    case "loading":
    case "error":
      return null;
    case "conflict":
      return (
        <Badge variant="error" size="sm">
          <T>Conflict</T>
        </Badge>
      );
    case "invalid":
      return (
        <Badge variant="error" size="sm">
          <T>Invalid JSON</T>
        </Badge>
      );
    case "saving":
      return (
        <Badge variant="info" size="sm">
          <Spinner size="xs" />
          <T>Saving…</T>
        </Badge>
      );
    case "dirty":
      return (
        <Badge variant="warning" size="sm">
          <T>Unsaved</T>
        </Badge>
      );
    case "clean":
      return (
        <Badge variant="success" size="sm">
          <T>Saved</T>
        </Badge>
      );
  }
}

export function SakubanSaveShortcutKbd() {
  const isMac = isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform);
  return <Kbd>{isMac ? "⌘S" : "Ctrl+S"}</Kbd>;
}

export interface SakubanArtifactRailItem {
  readonly path: string;
  readonly label: string;
  readonly trailing?: string | null | undefined;
}

export interface SakubanArtifactRailProps {
  readonly open: boolean;
  readonly ariaLabel: string;
  readonly resizeLabel: string;
  readonly title: string;
  readonly count: number;
  readonly returnToSectionRef: string | null;
  readonly returnDisabled?: boolean | undefined;
  readonly onNavigateToSection: (ref: string) => void;
  readonly canWrite: boolean;
  readonly isCreating: boolean;
  readonly onToggleCreating: () => void;
  readonly createPlaceholder: string;
  readonly createAriaLabel: string;
  readonly createValue: string;
  readonly onCreateValueChange: (value: string) => void;
  readonly onCreateSubmit: () => void;
  readonly onCreateCancel: () => void;
  readonly createSubmitting?: boolean | undefined;
  readonly items: ReadonlyArray<SakubanArtifactRailItem>;
  readonly itemIcon: ReactNode;
  readonly activePath: string | null;
  readonly onSelectPath: (path: string) => void;
  readonly emptyListMessage: string;
  readonly activeArtifactSelected: boolean;
  readonly backlinks: ReadonlyArray<{ readonly ref: string; readonly title: string }>;
  readonly backlinksDisabled?: boolean | undefined;
  readonly onCopyWikilink: () => void;
  readonly copiedWikilink?: boolean | undefined;
}

export function SakubanArtifactRail(props: SakubanArtifactRailProps) {
  if (!props.open) return null;
  const { returnToSectionRef } = props;

  return (
    <FileExplorerPane
      resizable
      side="left"
      storageKey="t3code.sakubanSpecBrowserWidth"
      defaultWidth={248}
      minWidth={188}
      ariaLabel={props.ariaLabel}
      resizeLabel={props.resizeLabel}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {returnToSectionRef ? (
          <div className="shrink-0 border-b border-border/60 px-2 py-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="w-full justify-start"
              disabled={props.returnDisabled}
              onClick={() => props.onNavigateToSection(returnToSectionRef)}
            >
              <ArrowLeftIcon />
              <T>Back to card</T>
            </Button>
          </div>
        ) : null}

        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-foreground">{props.title}</span>
            <Badge variant="secondary" size="sm">
              {props.count}
            </Badge>
          </div>
          {props.canWrite ? (
            <Button type="button" variant="outline" size="xs" onClick={props.onToggleCreating}>
              <PlusIcon />
              <T>New</T>
            </Button>
          ) : null}
        </div>

        {props.isCreating && props.canWrite ? (
          <form
            className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 bg-muted/30 p-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              props.onCreateSubmit();
            }}
          >
            <Input
              size="compact"
              dir="ltr"
              autoFocus
              value={props.createValue}
              onChange={(event) => props.onCreateValueChange(event.target.value)}
              placeholder={props.createPlaceholder}
              aria-label={props.createAriaLabel}
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button type="button" variant="ghost" size="xs" onClick={props.onCreateCancel}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="xs" disabled={props.createSubmitting}>
                <T>Create</T>
              </Button>
            </div>
          </form>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {props.items.length === 0 ? (
            <p className="m-0 px-2 py-4 text-center text-xs text-muted-foreground">
              {props.emptyListMessage}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {props.items.map((item) => {
                const isSelected = item.path === props.activePath;
                return (
                  <li key={item.path}>
                    <button
                      type="button"
                      aria-current={isSelected ? "page" : undefined}
                      onClick={() => props.onSelectPath(item.path)}
                      className={cn(
                        "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-start text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isSelected
                          ? "bg-accent font-medium text-accent-foreground"
                          : "text-foreground/85 hover:bg-accent/50 hover:text-foreground",
                      )}
                    >
                      <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">
                        {props.itemIcon}
                      </span>
                      <span dir="auto" className="min-w-0 flex-1 truncate">
                        {item.label}
                      </span>
                      {item.trailing ? (
                        <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                          {item.trailing}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {props.activeArtifactSelected ? (
          <div className="flex shrink-0 flex-col gap-2 border-t border-border/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-2xs font-medium text-muted-foreground">
                <T>Referenced by</T>
              </span>
              <Button type="button" variant="outline" size="xs" onClick={props.onCopyWikilink}>
                {props.copiedWikilink ? (
                  <>
                    <CheckIcon />
                    <T>Copied</T>
                  </>
                ) : (
                  <>
                    <CopyIcon />
                    <T>Copy wikilink</T>
                  </>
                )}
              </Button>
            </div>
            {props.backlinks.length === 0 ? (
              <p className="m-0 text-2xs text-muted-foreground">
                <T>Not referenced in any section yet.</T>
              </p>
            ) : (
              <ul className="m-0 flex max-h-32 list-none flex-col gap-0.5 overflow-y-auto p-0">
                {props.backlinks.map((backlink) => (
                  <li key={backlink.ref}>
                    <button
                      type="button"
                      dir="auto"
                      disabled={props.backlinksDisabled}
                      onClick={() => props.onNavigateToSection(backlink.ref)}
                      className="block w-full truncate rounded-md px-2 py-1 text-start text-xs text-foreground/85 outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64"
                    >
                      {backlink.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </FileExplorerPane>
  );
}

export function SakubanArtifactHeader({
  icon,
  title,
  displayPath,
  status,
  backToCard,
  actions,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly displayPath: string;
  readonly status: SakubanArtifactSaveStatus;
  readonly backToCard?:
    | {
        readonly onNavigate: () => void;
        readonly disabled?: boolean | undefined;
      }
    | undefined;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {backToCard ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={backToCard.disabled}
            onClick={backToCard.onNavigate}
          >
            <ArrowLeftIcon />
            <T>Back to card</T>
          </Button>
        ) : null}
        <span className="shrink-0 text-muted-foreground [&_svg]:size-4">{icon}</span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 dir="auto" className="truncate text-sm font-semibold text-foreground">
              {title}
            </h2>
            <SakubanArtifactStatusBadge status={status} />
          </div>
          <p dir="ltr" className="m-0 truncate font-mono text-2xs text-muted-foreground">
            {displayPath}
          </p>
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

export function SakubanArtifactConflictBanner({
  message,
  canWrite,
  overwriteDisabled,
  onReload,
  onOverwrite,
}: {
  readonly message: string;
  readonly canWrite: boolean;
  readonly overwriteDisabled?: boolean | undefined;
  readonly onReload: () => void;
  readonly onOverwrite: () => void;
}) {
  return (
    <div className="shrink-0 border-b border-border/60 bg-background px-3 py-2">
      <Alert size="compact" variant="warning">
        <AlertTriangleIcon />
        <AlertDescription>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 wrap-anywhere">{message}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="button" variant="outline" size="xs" onClick={onReload}>
                <T>Reload from disk</T>
              </Button>
              {canWrite ? (
                <Button
                  type="button"
                  variant="destructive-outline"
                  size="xs"
                  disabled={overwriteDisabled}
                  onClick={onOverwrite}
                >
                  <T>Overwrite with mine</T>
                </Button>
              ) : null}
            </div>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export function SakubanArtifactLoading({ label }: { readonly label: string }) {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-xs text-muted-foreground"
    >
      <Spinner size="md" tone="muted" role="presentation" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function SakubanArtifactEmpty({
  icon,
  title,
  description,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
