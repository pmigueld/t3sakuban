import { hashText } from "./hash.ts";
import { artifactTitle } from "./parse.ts";

export function diagramNameFromPath(path: string) {
  return artifactTitle(path.replace(/^diagrams\//i, "").replace(/(?:\.excalidraw)?\.png$/i, ""));
}

function pngView(bytes: Uint8Array) {
  return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : null;
}

export function parsePngDimensions(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null {
  const view = pngView(bytes);
  if (!view || bytes.length < 24 || view.getUint32(8) < 8 || view.getUint32(12) !== 0x49484452)
    return null;
  const width = view.getUint32(16),
    height = view.getUint32(20);
  return width && height && width <= 100000 && height <= 100000 ? { width, height } : null;
}

// TextDecoder's latin1 alias maps some bytes to Windows-1252 characters.
function latin1(bytes: Uint8Array) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return result;
}

export function extractPngTextChunk(bytes: Uint8Array, keyword: string): string | null {
  const view = pngView(bytes);
  if (!view) return null;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const start = offset + 8;
    offset = start + length + 4;
    if (offset > bytes.length || type === 0x49454e44) break;
    if (type !== 0x74455874) continue;
    const chunk = bytes.subarray(start, start + length);
    const split = chunk.indexOf(0);
    if (split === keyword.length && latin1(chunk.subarray(0, split)) === keyword)
      return latin1(chunk.subarray(split + 1));
  }
  return null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractExcalidrawPngEnvelope(
  bytes: Uint8Array,
):
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "deflate"; readonly data: Uint8Array }
  | null {
  const text = extractPngTextChunk(bytes, "application/vnd.excalidraw+json");
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!record(value)) return null;
    if (value.encoding === "bstring" && "encoded" in value) {
      if (typeof value.encoded !== "string" || typeof value.compressed !== "boolean") return null;
      const data = new Uint8Array(value.encoded.length);
      for (let i = 0; i < data.length; i++) data[i] = value.encoded.charCodeAt(i) & 255;
      return value.compressed
        ? { kind: "deflate", data }
        : { kind: "text", text: new TextDecoder().decode(data) };
    }
    return value.type === "excalidraw" ? { kind: "text", text } : null;
  } catch {
    return null;
  }
}

function clean(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

export function summarizeExcalidrawScene(scene: unknown, title: string, repoPath: string) {
  const elements: Record<string, unknown>[] =
    record(scene) && Array.isArray(scene.elements)
      ? scene.elements.filter((el: unknown) => record(el) && el.isDeleted !== true)
      : [];
  const frames = new Set<string>(),
    nodes = new Set<string>(),
    connections: string[] = [];
  const labels = new Map<string, string[]>(),
    names = new Map<string, string>();
  for (const el of elements) {
    if (el.type !== "text") continue;
    const text = clean(el.text);
    if (!text) continue;
    const id = clean(el.containerId);
    if (id) {
      const list = labels.get(id) ?? [];
      list.push(text);
      labels.set(id, list);
    } else nodes.add(text);
  }
  const label = (el: Record<string, unknown>) =>
    labels.get(clean(el.id))?.sort().join(" ") || clean(el.name);
  for (const el of elements) {
    const type = clean(el.type);
    if (!type || type === "arrow" || type === "line") continue;
    const name = type === "text" ? clean(el.text) : label(el);
    if (type === "frame" && name) frames.add(name);
    else if (type !== "text" && type !== "frame" && name) nodes.add(name);
    const id = clean(el.id);
    if (id) names.set(id, name || type);
  }
  const endpoint = (binding: unknown) =>
    record(binding) ? names.get(clean(binding.elementId)) : undefined;
  for (const el of elements) {
    if (el.type !== "arrow" && el.type !== "line") continue;
    const from = endpoint(el.startBinding),
      to = endpoint(el.endBinding);
    const text = label(el);
    if (from && to) connections.push(`${from} -> ${to}${text ? ` [${text}]` : ""}`);
  }
  const lines = [`Diagram: ${title}`, `Source: ${repoPath}`];
  function append(heading: string, items: string[]) {
    if (items.length) lines.push(heading, ...items.sort().map((item) => "- " + item));
  }
  append("Frames:", [...frames]);
  append("Nodes:", [...nodes]);
  append("Connections:", connections);
  if (lines.length === 2) lines.push("(empty diagram)");
  const summaryText = lines.join("\n");
  return {
    summaryText,
    contextHash: hashText(summaryText),
    nodeCount: nodes.size,
    edgeCount: connections.length,
  };
}
