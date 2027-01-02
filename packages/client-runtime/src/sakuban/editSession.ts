interface Snapshot<T> {
  readonly path: string;
  readonly savedHash: string | null;
  readonly savedValue: T;
}

interface Remote<T> {
  readonly remoteHash: string | null;
  readonly remoteValue: T;
}

export type SpecEditSession<T> = Snapshot<T> & { readonly draftValue: T } & (
    | { readonly kind: "clean" }
    | ({ readonly kind: "dirty"; readonly errorMessage?: string } & (
        | Remote<T>
        | { readonly remoteHash?: never; readonly remoteValue?: never }
      ))
    | { readonly kind: "saving" | "savingDirty"; readonly inFlightValue: T }
    | ({ readonly kind: "conflict"; readonly conflictMessage: string } & Remote<T>)
  );

export type SpecSaveResult<T> =
  | { type: "SAVE_OK"; savedHash: string | null; savedValue: T }
  | ({ type: "SAVE_CONFLICT"; message: string } & Remote<T>)
  | { type: "SAVE_ERROR"; message: string };

type UserEvent<T> =
  | { type: "EDIT"; value: T; equals?: (a: T, b: T) => boolean }
  | { type: "REMOTE_SYNC"; hash: string | null; value: T }
  | { type: "REBASE"; savedHash: string | null }
  | { type: "ACCEPT_REMOTE" }
  | { type: "DISCARD" };

export type SpecEditEvent<T> = UserEvent<T> | { type: "SAVE_START" } | SpecSaveResult<T>;

export function createSpecEditSession<T>({
  path,
  savedHash,
  savedValue,
}: Snapshot<T>): SpecEditSession<T> {
  return { kind: "clean", path, savedHash, savedValue, draftValue: savedValue };
}

export function isSpecSessionSaving<T>(state: SpecEditSession<T>) {
  return state.kind === "saving" || state.kind === "savingDirty";
}

export function transitionSpecEditSession<T>(
  state: SpecEditSession<T>,
  event: SpecEditEvent<T>,
): SpecEditSession<T> {
  const { path, savedHash, savedValue, draftValue } = state;
  const base = { path, savedHash, savedValue };
  switch (event.type) {
    case "EDIT": {
      const { value, equals = Object.is } = event;
      if ("inFlightValue" in state) {
        return {
          ...state,
          kind: equals(value, state.inFlightValue) ? "saving" : "savingDirty",
          draftValue: value,
        };
      }
      if (state.kind !== "conflict" && equals(value, savedValue)) {
        return state.kind === "clean" ? state : createSpecEditSession(base);
      }
      const remote =
        "remoteHash" in state && "remoteValue" in state
          ? { remoteHash: state.remoteHash, remoteValue: state.remoteValue }
          : {};
      return { ...base, ...remote, kind: "dirty", draftValue: value };
    }
    case "SAVE_START":
      return state.kind === "dirty"
        ? { ...base, kind: "saving", draftValue, inFlightValue: draftValue }
        : state;
    case "SAVE_OK":
      if (!isSpecSessionSaving(state)) return state;
      return state.kind === "saving"
        ? createSpecEditSession({ path, ...event })
        : {
            path,
            kind: "dirty",
            savedHash: event.savedHash,
            savedValue: event.savedValue,
            draftValue,
          };
    case "SAVE_CONFLICT":
      return isSpecSessionSaving(state)
        ? {
            ...base,
            kind: "conflict",
            draftValue,
            remoteHash: event.remoteHash,
            remoteValue: event.remoteValue,
            conflictMessage: event.message,
          }
        : state;
    case "SAVE_ERROR":
      return isSpecSessionSaving(state)
        ? { ...base, kind: "dirty", draftValue, errorMessage: event.message }
        : state;
    case "REMOTE_SYNC":
      if (state.kind === "clean")
        return createSpecEditSession({ path, savedHash: event.hash, savedValue: event.value });
      if (state.kind === "dirty" || state.kind === "conflict")
        return { ...state, remoteHash: event.hash, remoteValue: event.value };
      return state;
    case "REBASE":
      if (state.kind !== "dirty" && state.kind !== "conflict") return state;
      return {
        kind: "dirty",
        path,
        savedHash: event.savedHash,
        savedValue:
          "remoteValue" in state && state.remoteHash === event.savedHash
            ? state.remoteValue
            : savedValue,
        draftValue,
      };
    case "ACCEPT_REMOTE":
      return "remoteHash" in state && "remoteValue" in state
        ? createSpecEditSession({
            path,
            savedHash: state.remoteHash,
            savedValue: state.remoteValue,
          })
        : state;
    case "DISCARD":
      return state.kind === "dirty" || state.kind === "conflict"
        ? createSpecEditSession(base)
        : state;
  }
}

export interface SpecSaveControllerOptions<T> extends Snapshot<T> {
  readonly debounceMs?: number;
  readonly equals?: (a: T, b: T) => boolean;
  readonly save: (input: {
    path: string;
    savedHash: string | null;
    value: T;
  }) => Promise<SpecSaveResult<T>>;
}

export class SpecSaveController<T> {
  private state: SpecEditSession<T>;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<boolean> | undefined;
  private disposed = false;

  private readonly options: SpecSaveControllerOptions<T>;
  constructor(options: SpecSaveControllerOptions<T>) {
    this.options = options;
    this.state = createSpecEditSession(options);
  }

  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.disposed = false;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private apply(event: SpecEditEvent<T>) {
    const next = transitionSpecEditSession(this.state, event);
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  edit(value: T) {
    this.dispatch({ type: "EDIT", value, equals: this.options.equals ?? Object.is });
  }

  rebaseSavedHash(savedHash: string | null): void {
    this.dispatch({ type: "REBASE", savedHash });
  }

  dispatch(event: UserEvent<T>) {
    if (this.disposed) return;
    this.apply(event);
    if (event.type === "REMOTE_SYNC") return;
    this.pause();
    const delay = this.options.debounceMs ?? 0;
    if (this.state.kind === "dirty" && delay > 0 && !this.disposed) {
      // oxlint-disable-next-line effecttsgo/global-timers -- Client edits are debounced outside an Effect runtime.
      this.timer = setTimeout(() => {
        void this.flush();
      }, delay);
    }
  }

  pause(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  flush(): Promise<boolean> {
    this.pause();
    if (this.pending) return this.pending;
    if (this.disposed || this.state.kind !== "dirty")
      return Promise.resolve(this.state.kind === "clean");
    // Publish the shared promise before SAVE_START notifies subscribers.
    const pending = Promise.withResolvers<boolean>();
    this.pending = pending.promise;
    void this.drain().then(pending.resolve, pending.reject);
    return pending.promise;
  }

  private async drain(): Promise<boolean> {
    try {
      while (!this.disposed && this.state.kind === "dirty") {
        this.pause();
        const { path, savedHash, draftValue } = this.state;
        this.apply({ type: "SAVE_START" });
        let result: SpecSaveResult<T>;
        try {
          result = await this.options.save({ path, savedHash, value: draftValue });
        } catch (error) {
          result = {
            type: "SAVE_ERROR",
            message: error instanceof Error ? error.message : String(error),
          };
        }
        this.apply(result);
        if (result.type !== "SAVE_OK") return false;
      }
      return this.state.kind === "clean";
    } finally {
      this.pending = undefined;
    }
  }

  dispose() {
    this.disposed = true;
    this.pause();
    this.listeners.clear();
  }
}
