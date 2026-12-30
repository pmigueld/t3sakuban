import { useAtomValue } from "@effect/atom-react";
import { TrimmedNonEmptyString, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";

import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { providersIgnoringCheckedAtAtom } from "~/state/server";

const LAST_MODELS_STORAGE_KEY = "t3code:sakuban:last-models";
const LastModels = Schema.Array(Schema.String);
const NO_MODELS: ReadonlyArray<string> = [];
const MODELS_PER_PROVIDER = 3;

interface SakubanModelOption {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

function collectModelOptions(providers: ReadonlyArray<ServerProvider>): SakubanModelOption[] {
  return providers.filter(isProviderAvailable).flatMap((provider) => {
    const current = provider.models.filter((model) => !model.isLegacy);
    const listed = current.length > 0 ? current : provider.models.slice(0, 1);
    return listed.slice(0, MODELS_PER_PROVIDER).map((model) => ({
      key: `${provider.instanceId}:${model.slug}`,
      label: getTriggerDisplayModelName(model, provider.driver),
      selection: {
        instanceId: provider.instanceId,
        model: TrimmedNonEmptyString.make(model.slug),
      },
    }));
  });
}

export function useSakubanModels(environmentId: EnvironmentId): {
  readonly options: ReadonlyArray<SakubanModelOption>;
  readonly selected: ReadonlyArray<SakubanModelOption>;
  readonly toggle: (key: string) => void;
} {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const [rememberedKeys, setRememberedKeys] = useLocalStorage(
    LAST_MODELS_STORAGE_KEY,
    NO_MODELS,
    LastModels,
  );
  const options = collectModelOptions(providers);
  const remembered = options.filter((option) => rememberedKeys.includes(option.key));
  const selected = remembered.length > 0 ? remembered : options.slice(0, 1);

  const toggle = (key: string) => {
    const keys = selected.map((option) => option.key);
    const next = keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key];
    if (next.length > 0) setRememberedKeys(next);
  };

  return { options, selected, toggle };
}
