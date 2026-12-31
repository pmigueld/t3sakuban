import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";

import { resolveModelPickerSelectedModel } from "~/components/chat/ModelPickerContent";
import { getTriggerDisplayModelName, type ModelEsque } from "~/components/chat/providerIconUtils";
import { rememberedModelOptions } from "~/components/chat/useComposerSelection";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { providersIgnoringCheckedAtAtom } from "~/state/server";

const LAST_MODELS_STORAGE_KEY = "t3code:sakuban:last-models";
const LastModelsSchema = Schema.NullOr(Schema.Array(Schema.String));

interface SakubanSelectedModel {
  readonly key: string;
  readonly label: string;
  readonly entry: ProviderInstanceEntry;
  readonly selection: ModelSelection;
}

function toModelKey(instanceId: ProviderInstanceId, model: string): string {
  return `${instanceId}:${model}`;
}

function parseModelKey(
  raw: string,
): { readonly instanceId: ProviderInstanceId; readonly model: string } | null {
  const idx = raw.indexOf(":");
  if (idx <= 0 || idx >= raw.length - 1) return null;
  const instanceId = raw.slice(0, idx);
  const model = raw.slice(idx + 1);
  if (!instanceId || !model) return null;
  return { instanceId: ProviderInstanceId.make(instanceId), model };
}

function resolveSelectedModel(
  instanceId: ProviderInstanceId,
  model: string,
  entryById: ReadonlyMap<ProviderInstanceId, ProviderInstanceEntry>,
  optionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>,
): SakubanSelectedModel | null {
  const entry = entryById.get(instanceId);
  if (!entry || !isProviderInstancePickerReady(entry)) return null;
  const options = optionsByInstance.get(instanceId) ?? [];
  const option = resolveModelPickerSelectedModel({
    driverKind: entry.driverKind,
    model,
    options,
  });
  if (!option || option.isUnavailable) return null;
  const modelCapabilities = entry.models.find((c) => c.slug === option.slug)?.capabilities;
  return {
    key: toModelKey(instanceId, option.slug),
    label: getTriggerDisplayModelName(option, entry.driverKind),
    entry,
    selection: normalizeSelectionOptions(
      createModelSelection(
        instanceId,
        option.slug,
        rememberedModelOptions(instanceId, option.slug),
      ),
      entry.driverKind,
      modelCapabilities,
    ),
  };
}

export function useSakubanModels(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly selected: ReadonlyArray<SakubanSelectedModel>;
  readonly activeInstanceId: ProviderInstanceId | null;
  readonly activeModel: string;
  readonly toggleModel: (instanceId: ProviderInstanceId, model: string) => void;
  readonly removeModel: (key: string) => void;
  readonly clearModels: () => void;
} {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const [rememberedKeys, setRememberedKeys] = useLocalStorage(
    LAST_MODELS_STORAGE_KEY,
    null,
    LastModelsSchema,
  );

  const instanceEntries = providerInstanceEntriesFor(providers, settings, projectId);
  const entryById = new Map(instanceEntries.map((entry) => [entry.instanceId, entry] as const));
  const baseOptionsByInstance = getCustomModelOptionsByInstance(settings, providers);

  const resolveDefaultModel = (): SakubanSelectedModel | null => {
    const projectOverride = settings.projectSettingsOverrides[projectId]?.defaultModelSelection;
    const defaultSelection =
      projectOverride ??
      settings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, projectId);
    const resolvedDefault = defaultSelection
      ? resolveSelectedModel(
          defaultSelection.instanceId,
          defaultSelection.model,
          entryById,
          baseOptionsByInstance,
        )
      : null;
    if (resolvedDefault) return resolvedDefault;
    const readyEntry =
      instanceEntries.find(isProviderInstancePickerReady) ?? instanceEntries[0] ?? null;
    if (!readyEntry) return null;
    const options = baseOptionsByInstance.get(readyEntry.instanceId) ?? [];
    const firstModel =
      options.find((model) => !model.isLegacy && !model.isUnavailable) ??
      options.find((model) => !model.isUnavailable);
    return firstModel
      ? resolveSelectedModel(
          readyEntry.instanceId,
          firstModel.slug,
          entryById,
          baseOptionsByInstance,
        )
      : null;
  };

  let selected: SakubanSelectedModel[] = [];
  if (rememberedKeys === null) {
    const fallback = resolveDefaultModel();
    if (fallback) selected = [fallback];
  } else {
    const seen = new Set<string>();
    for (const raw of rememberedKeys) {
      const parsed = parseModelKey(raw);
      if (!parsed) continue;
      const resolved = resolveSelectedModel(
        parsed.instanceId,
        parsed.model,
        entryById,
        baseOptionsByInstance,
      );
      if (resolved && !seen.has(resolved.key)) {
        seen.add(resolved.key);
        selected.push(resolved);
      }
    }
    if (rememberedKeys.length > 0 && selected.length === 0) {
      const fallback = resolveDefaultModel();
      if (fallback) selected = [fallback];
    }
  }

  const firstReadyEntry =
    instanceEntries.find(isProviderInstancePickerReady) ?? instanceEntries[0] ?? null;
  const activeInstanceId = selected[0]?.selection.instanceId ?? firstReadyEntry?.instanceId ?? null;
  const activeModel =
    selected[0]?.selection.model ??
    (activeInstanceId ? (baseOptionsByInstance.get(activeInstanceId)?.[0]?.slug ?? "") : "");

  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId ?? undefined,
    activeModel || undefined,
  );

  const toggleModel = (instanceId: ProviderInstanceId, model: string) => {
    const key = toModelKey(instanceId, model);
    const keys = selected.map((item) => item.key);
    const next = keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key];
    setRememberedKeys(next);
  };

  const removeModel = (key: string) => {
    setRememberedKeys(selected.map((item) => item.key).filter((other) => other !== key));
  };

  const clearModels = () => {
    setRememberedKeys([]);
  };

  return {
    instanceEntries,
    modelOptionsByInstance,
    selected,
    activeInstanceId,
    activeModel,
    toggleModel,
    removeModel,
    clearModels,
  };
}
