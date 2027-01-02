import { hashText } from "./hash.ts";
import { artifactTitle } from "./parse.ts";

export interface DeclarativeTransition {
  readonly target?: string | readonly string[];
  readonly guard?: string;
  readonly actions?: string | readonly string[];
  readonly description?: string;
}
type TransitionSpec = string | DeclarativeTransition | readonly (string | DeclarativeTransition)[];
export interface DeclarativeStateNode {
  readonly type?: "atomic" | "compound" | "parallel" | "final" | "history";
  readonly history?: "shallow" | "deep";
  readonly initial?: string;
  readonly description?: string;
  readonly entry?: string | readonly string[];
  readonly exit?: string | readonly string[];
  readonly on?: Readonly<Record<string, TransitionSpec>>;
  readonly always?: TransitionSpec;
  readonly after?: Readonly<Record<string, TransitionSpec>>;
  readonly states?: Readonly<Record<string, DeclarativeStateNode>>;
  readonly tags?: string | readonly string[];
  readonly meta?: Readonly<Record<string, unknown>>;
}
export interface DeclarativeStatechart extends DeclarativeStateNode {
  readonly id: string;
  readonly context?: Readonly<Record<string, unknown>>;
}
export interface StatechartDiagnostic {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly statePath?: string;
}

export function statechartNameFromPath(path: string) {
  return artifactTitle(path.replace(/^statecharts\//i, "").replace(/\.machine\.json$/i, ""));
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object");
  return value as Record<string, unknown>;
}

function strings(value: unknown, key: string, multiple = true): string[] {
  if (value === undefined) return [];
  const values: unknown[] = multiple && Array.isArray(value) ? value : [value];
  return values.map((item) => {
    if (typeof item !== "string") throw new Error(`${key} must use string names`);
    return item;
  });
}

function validateNode(node: Record<string, unknown>, guards: Set<string>, actions: Set<string>) {
  for (const key of ["description", "initial", "type", "history"]) strings(node[key], key, false);
  if (
    node.type !== undefined &&
    !["atomic", "compound", "parallel", "final", "history"].includes(String(node.type))
  )
    throw new Error("Invalid state type");
  if (node.history !== undefined && !["shallow", "deep"].includes(String(node.history)))
    throw new Error("Invalid history type");
  if (node.meta !== undefined) object(node.meta);
  strings(node.tags, "tags");
  for (const key of ["entry", "exit"])
    for (const name of strings(node[key], key)) actions.add(name);
  const specs: unknown[] = [];
  if (node.always !== undefined) specs.push(node.always);
  for (const key of ["on", "after"])
    if (node[key] !== undefined) specs.push(...Object.values(object(node[key])));
  for (const spec of specs) {
    for (const item of Array.isArray(spec) ? spec : [spec]) {
      if (typeof item === "string") continue;
      const transition = object(item);
      strings(transition.target, "target");
      strings(transition.description, "description", false);
      for (const name of strings(transition.guard, "guard", false)) guards.add(name);
      for (const name of strings(transition.actions, "actions")) actions.add(name);
    }
  }
  if (node.states !== undefined)
    for (const child of Object.values(object(node.states)))
      validateNode(object(child), guards, actions);
}

export function parseStatechartConfig(
  rawJson: string,
  fallbackId?: string,
):
  | {
      readonly ok: true;
      readonly config: DeclarativeStatechart;
      readonly canonicalJson: string;
      readonly contextHash: string;
      readonly diagnostics: readonly StatechartDiagnostic[];
      readonly guards: readonly string[];
      readonly actions: readonly string[];
    }
  | { readonly ok: false; readonly error: string } {
  try {
    const root = object(
      JSON.parse(rawJson, (key, value: unknown) => {
        if (["__proto__", "constructor", "prototype"].includes(key))
          throw new Error("Unsafe key: " + key);
        return value;
      }),
    );
    if (root.context !== undefined) object(root.context);
    const guards = new Set<string>(),
      actions = new Set<string>();
    validateNode(root, guards, actions);
    const id = (typeof root.id === "string" && root.id.trim()) || fallbackId?.trim() || "machine";
    const config: DeclarativeStatechart = { ...root, id };
    const canonicalJson = JSON.stringify(config, (_key, value: unknown) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = object(value);
        return Object.fromEntries(
          Object.keys(record)
            .sort()
            .map((k) => [k, record[k]]),
        );
      }
      return value;
    });
    return {
      ok: true,
      config,
      canonicalJson,
      contextHash: hashText(canonicalJson),
      diagnostics: validateStatechartTopology(config),
      guards: [...guards].sort(),
      actions: [...actions].sort(),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid statechart" };
  }
}

function join(parent: string, name: string) {
  return parent ? parent + "." + name : name;
}

function graph(config: DeclarativeStatechart) {
  const nodes = new Map<string, DeclarativeStateNode>();
  const edges = new Map<
    string,
    {
      rawEvent: string | null;
      transitionIndex: number;
      guard: string | undefined;
      event: string;
      target: string;
      destination: string | undefined;
    }[]
  >();
  function visit(path: string, node: DeclarativeStateNode) {
    nodes.set(path, node);
    for (const [key, child] of Object.entries(node.states ?? {})) visit(join(path, key), child);
  }
  visit("", config);
  function resolve(path: string, target: string) {
    if (target.startsWith("#")) {
      if (target === "#" + config.id) return "";
      if (!target.startsWith("#" + config.id + ".")) return undefined;
      return target.slice(config.id.length + 2);
    }
    if (target.startsWith(".")) return join(path, target.slice(1));
    return join(path.slice(0, Math.max(0, path.lastIndexOf("."))), target);
  }
  for (const [path, node] of nodes) {
    const specs: [string, TransitionSpec, string | null][] = [];
    for (const [event, spec] of Object.entries(node.on ?? {})) specs.push([event, spec, event]);
    for (const [delay, spec] of Object.entries(node.after ?? {})) specs.push([delay, spec, null]);
    if (node.always !== undefined) specs.push(["always", node.always, null]);
    edges.set(path, []);
    for (const [event, spec, rawEvent] of specs) {
      const items: readonly (string | DeclarativeTransition)[] = [spec].flat();
      for (const [transitionIndex, item] of items.entries()) {
        const transition = typeof item === "string" ? { target: item } : item;
        for (const target of strings(transition.target, "target")) {
          const destination = resolve(path, target);
          edges.get(path)?.push({
            rawEvent,
            transitionIndex,
            guard: transition.guard,
            event: event + (transition.guard ? " [" + transition.guard + "]" : ""),
            target,
            destination:
              destination !== undefined && nodes.has(destination) ? destination : undefined,
          });
        }
      }
    }
  }
  return { nodes, edges };
}

function validateStatechartTopology(config: DeclarativeStatechart): StatechartDiagnostic[] {
  const { nodes, edges } = graph(config);
  const diagnostics: StatechartDiagnostic[] = [];
  for (const [path, node] of nodes) {
    const states = Object.keys(node.states ?? {});
    if (
      !states.length &&
      (!path || node.states || node.type === "compound" || node.type === "parallel")
    ) {
      diagnostics.push({ severity: "error", statePath: path, message: "Missing or empty states" });
    } else if (
      (states.length && node.type !== "parallel" && !node.initial) ||
      (node.initial !== undefined && !states.includes(node.initial))
    ) {
      diagnostics.push({
        severity: "error",
        statePath: path,
        message: "Missing or invalid initial state: " + (node.initial ?? ""),
      });
    }
    for (const edge of edges.get(path) ?? [])
      if (edge.destination === undefined)
        diagnostics.push({
          severity: "warning",
          statePath: path,
          message: "Unknown transition target: " + edge.target,
        });
  }
  const reachable = new Set([""]);
  for (const path of reachable) {
    const node = nodes.get(path);
    if (!node) continue;
    if (path) reachable.add(path.slice(0, Math.max(0, path.lastIndexOf("."))));
    if (node.type === "parallel")
      for (const key of Object.keys(node.states ?? {})) reachable.add(join(path, key));
    if (node.initial) reachable.add(join(path, node.initial));
    for (const edge of edges.get(path) ?? [])
      if (edge.destination !== undefined) reachable.add(edge.destination);
  }
  for (const path of nodes.keys())
    if (!reachable.has(path))
      diagnostics.push({
        severity: "warning",
        statePath: path,
        message: "Unreachable state: " + path,
      });
  return diagnostics;
}

function safeLabel(text: string) {
  return (
    text
      .replace(/url\s*\(/gi, " ")
      .replace(/[^\p{L}\p{N} _.[\]-]/gu, " ")
      .replace(/-{2,}/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "unnamed"
  );
}

export interface StatechartMermaidEdge {
  readonly edgeIndex: number;
  readonly sourcePath: string;
  readonly event: string | null;
  readonly transitionIndex: number;
  readonly guard?: string | undefined;
  readonly label: string;
}

export function buildStatechartMermaid(
  config: DeclarativeStatechart,
  activeStatePaths?: ReadonlySet<string>,
): {
  readonly source: string;
  readonly edges: readonly StatechartMermaidEdge[];
} {
  const mermaidEdges: StatechartMermaidEdge[] = [];
  let edgeIndex = 0;
  const { nodes, edges } = graph(config);
  const ids = new Map([...nodes.keys()].map((path, i) => [path, "s" + i]));
  const lines = ["stateDiagram-v2"];
  function render(path: string, node: DeclarativeStateNode, indent: string) {
    let index = 0;
    for (const [name, child] of Object.entries(node.states ?? {})) {
      if (node.type === "parallel" && index++ > 0) lines.push(indent + "--");
      const key = join(path, name);
      const id = ids.get(key);
      const declaration = indent + `state "${safeLabel(name)}" as ${id}`;
      if (child.states) {
        lines.push(declaration + " {");
        render(key, child, indent + "  ");
        lines.push(indent + "}");
      } else lines.push(declaration);
      if (child.type === "final") {
        lines.push(indent + id + " --> [*]");
        edgeIndex++;
      }
    }
    if (node.initial && ids.has(join(path, node.initial))) {
      lines.push(indent + "[*] --> " + ids.get(join(path, node.initial)));
      edgeIndex++;
    }
  }
  render("", config, "  ");
  for (const [path, transitions] of edges)
    for (const { event, rawEvent, transitionIndex, guard, destination } of transitions) {
      if (!destination) continue;
      const currentIndex = edgeIndex++;
      const label = safeLabel(event);
      lines.push(`  ${path ? ids.get(path) : "[*]"} --> ${ids.get(destination)} : ${label}`);
      if (rawEvent !== null) {
        mermaidEdges.push({
          edgeIndex: currentIndex,
          sourcePath: path,
          event: rawEvent,
          transitionIndex,
          guard,
          label,
        });
      }
    }
  if (activeStatePaths?.size) {
    lines.push("  classDef active fill:#2563eb,stroke:#1d4ed8,color:#ffffff");
    for (const [path, id] of ids)
      if (path && activeStatePaths.has(path)) lines.push(`  class ${id} active`);
  }
  return { source: lines.join("\n"), edges: mermaidEdges };
}

export function statechartToMermaid(
  config: DeclarativeStatechart,
  activeStatePaths?: ReadonlySet<string>,
): string {
  return buildStatechartMermaid(config, activeStatePaths).source;
}

export function defaultStatechartTemplate(id: string) {
  return JSON.stringify(
    {
      id,
      initial: "idle",
      states: {
        idle: { on: { START: { target: "loading", guard: "canStart", actions: "startLoading" } } },
        loading: { on: { RESOLVE: "success", REJECT: "error" } },
        success: { type: "final" },
        error: { on: { RETRY: "loading" } },
      },
    },
    null,
    2,
  );
}
