import { useAtomValue } from "@effect/atom-react";
import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  compileContext,
  type RunScope,
  type Section,
  type SpecWorkspace,
} from "@t3tools/shared/sakuban";
import { T, Var, useGT } from "gt-react";
import { PlayIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { serverEnvironment } from "~/state/server";
import { useSakubanLaunch } from "./useSakubanLaunch";

const LAST_MODELS_STORAGE_KEY = "t3code:sakuban:last-models";

interface ModelOption {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

function collectAvailableModels(providers: ReadonlyArray<ServerProvider>): ModelOption[] {
  const options: ModelOption[] = [];
  for (const provider of providers) {
    if (!isProviderAvailable(provider)) continue;
    const defaultModel =
      provider.models.find((m) => m.isDefault && !m.isLegacy) ??
      provider.models.find((m) => !m.isLegacy) ??
      provider.models[0];
    const picked = provider.models.filter((m) => !m.isLegacy).slice(0, 3);
    const list = picked.length > 0 ? picked : defaultModel ? [defaultModel] : [];
    for (const model of list) {
      const key = `${provider.instanceId}:${model.slug}`;
      options.push({
        key,
        label: model.shortName ?? model.name,
        selection: {
          instanceId: provider.instanceId as ProviderInstanceId,
          model: TrimmedNonEmptyString.make(model.slug),
        },
      });
    }
  }
  return options;
}

function readRememberedModelKeys(): string[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(LAST_MODELS_STORAGE_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

function writeRememberedModelKeys(keys: ReadonlyArray<string>): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(LAST_MODELS_STORAGE_KEY, JSON.stringify(keys));
}

function formatTokens(tokens: number): string {
  if (tokens < 1000) return `~${tokens} tok`;
  return `~${(tokens / 1000).toFixed(1)}k tok`;
}

export interface SakubanLaunchPopoverProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspace: SpecWorkspace;
  readonly section: Section;
  readonly defaultScope?: RunScope;
  readonly onLaunched?: () => void;
  readonly onClose?: () => void;
  readonly onOpenComposer?: (compiledText: string, section: Section) => void;
}

export function SakubanLaunchPopover({
  environmentId,
  projectId,
  workspace,
  section,
  defaultScope = "slice",
  onLaunched,
  onClose,
  onOpenComposer,
}: SakubanLaunchPopoverProps) {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = serverConfig?.providers ?? [];
  const modelOptions = collectAvailableModels(providers);

  const [scope, setScope] = useState<RunScope>(defaultScope);
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => readRememberedModelKeys());
  const { launch, launching } = useSakubanLaunch({ environmentId, projectId });

  const availableKeySet = new Set(modelOptions.map((opt) => opt.key));
  const validSelectedKeys = selectedKeys.filter((k) => availableKeySet.has(k));
  const activeKeys =
    validSelectedKeys.length > 0 ? validSelectedKeys : modelOptions[0] ? [modelOptions[0].key] : [];

  const compiled = compileContext(workspace, section.ref, scope);

  const toggleModel = (key: string) => {
    const next = activeKeys.includes(key)
      ? activeKeys.filter((k) => k !== key)
      : [...activeKeys, key];
    if (next.length === 0) return;
    setSelectedKeys(next);
    writeRememberedModelKeys(next);
  };

  const handleStart = async () => {
    const models = modelOptions
      .filter((opt) => activeKeys.includes(opt.key))
      .map((opt) => opt.selection);
    if (models.length === 0) return;
    const result = await launch({
      sectionRef: section.ref,
      scope,
      models,
    });
    if (result.createdThreadIds.length > 0) {
      onLaunched?.();
    }
  };

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-popover p-3 shadow-md"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setScope("slice")}
            className={`rounded px-2 py-0.5 font-medium transition-colors ${
              scope === "slice"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <T>Slice</T>
          </button>
          <button
            type="button"
            onClick={() => setScope("chain")}
            className={`rounded px-2 py-0.5 font-medium transition-colors ${
              scope === "chain"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <T>Chain</T>
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          {compiled ? (
            <span className="font-mono text-2xs text-muted-foreground">
              <T>
                <Var>{compiled.includedRefs.length}</Var> sec ·{" "}
                <Var>{formatTokens(compiled.tokensEstimate)}</Var>
              </T>
            </span>
          ) : null}
          {onClose ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close launch popover`}
              onClick={onClose}
            >
              <XIcon />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {modelOptions.length === 0 ? (
          <span className="text-xs text-muted-foreground">
            <T>No available models on this host.</T>
          </span>
        ) : (
          modelOptions.map((opt) => {
            const active = activeKeys.includes(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => toggleModel(opt.key)}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary/12 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <Button
          size="xs"
          variant="default"
          disabled={launching || activeKeys.length === 0}
          onClick={() => void handleStart()}
        >
          <PlayIcon />
          {launching ? (
            <T>Starting…</T>
          ) : activeKeys.length === 1 ? (
            <T>Start 1 run</T>
          ) : (
            <T>
              Start <Var>{activeKeys.length}</Var> runs
            </T>
          )}
        </Button>
        {onOpenComposer && compiled ? (
          <Button size="xs" variant="ghost" onClick={() => onOpenComposer(compiled.text, section)}>
            <SquarePenIcon />
            <T>Composer</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
