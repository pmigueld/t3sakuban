import "@excalidraw/excalidraw/index.css";

import { Excalidraw, exportToBlob, getSceneVersion, loadFromBlob } from "@excalidraw/excalidraw";
import { extractExcalidrawPngEnvelope } from "@t3tools/shared/sakuban";
import { T, useGT, Var } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from "react";
import { SakubanArtifactLoading } from "./SakubanArtifactShell";
import { SakubanInlineAlert } from "./SakubanAuxPanel";

// Point Excalidraw at the self-hosted font assets emitted by excalidrawFontsPlugin()
// before the component mounts so Electron CSP never blocks CDN font requests.
(globalThis as Record<string, unknown>).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

type ExcalidrawProps = ComponentProps<typeof Excalidraw>;
type ExcalidrawApi = Parameters<NonNullable<ExcalidrawProps["excalidrawAPI"]>>[0];
type InitialData = NonNullable<ExcalidrawProps["initialData"]>;
type SceneElements = Parameters<typeof getSceneVersion>[0];
type SceneAppState = Parameters<NonNullable<ExcalidrawProps["onChange"]>>[1];

export interface SakubanExcalidrawCanvasHandle {
  readonly exportPngBlob: () => Promise<{
    readonly blob: Blob;
    readonly sceneVersion: number;
  } | null>;
  readonly exportPngBase64: () => Promise<{
    readonly pngBase64: string;
    readonly sceneVersion: number;
  } | null>;
}

export interface SakubanExcalidrawCanvasProps {
  readonly diagramKey: string;
  readonly initialPngUrl: string | null;
  readonly theme: "light" | "dark";
  readonly readOnly?: boolean;
  readonly canvasRef?: Ref<SakubanExcalidrawCanvasHandle>;
  readonly onSceneChange?: (sceneVersion: number) => void;
  readonly onReady?: (initialSceneVersion: number) => void;
  readonly onLoadStatusChange?: (status: "ready" | "error") => void;
}

async function blobToRawBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

type LoadState =
  | { readonly status: "loading"; readonly key: string }
  | { readonly status: "readonly-image"; readonly key: string; readonly previewUrl: string }
  | { readonly status: "ready"; readonly key: string; readonly initialData: InitialData }
  | { readonly status: "error"; readonly key: string; readonly message: string };

async function fetchDiagramScene(
  url: string,
  signal: AbortSignal,
): Promise<
  | { readonly ok: true; readonly mode: "readonly-image"; readonly previewUrl: string }
  | {
      readonly ok: true;
      readonly mode: "scene";
      readonly initialData: InitialData;
      readonly version: number;
    }
  | { readonly ok: false; readonly message: string }
> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) {
      return { ok: false, message: `HTTP ${response.status}` };
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const pngBlob = new Blob([bytes], { type: "image/png" });
    if (extractExcalidrawPngEnvelope(bytes) === null) {
      return { ok: true, mode: "readonly-image", previewUrl: URL.createObjectURL(pngBlob) };
    }
    const restored = await loadFromBlob(pngBlob, null, null);
    const version = getSceneVersion(restored.elements);
    return {
      ok: true,
      mode: "scene",
      version,
      initialData: {
        elements: restored.elements,
        appState: restored.appState,
        files: restored.files,
      },
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "",
    };
  }
}

export default function SakubanExcalidrawCanvas({
  diagramKey,
  initialPngUrl,
  theme,
  readOnly = false,
  canvasRef,
  onSceneChange,
  onReady,
  onLoadStatusChange,
}: SakubanExcalidrawCanvasProps) {
  const gt = useGT();
  const apiRef = useRef<ExcalidrawApi | null>(null);
  const lastSceneVersionRef = useRef<number>(0);
  const lastBackgroundRef = useRef<string | null>(null);
  const changeRevisionRef = useRef<number>(0);
  const loadedKeyRef = useRef<string | null>(null);
  const notifyReady = useEffectEvent((version: number) => {
    onReady?.(version);
  });
  const notifyLoadStatus = useEffectEvent((status: "ready" | "error") => {
    onLoadStatusChange?.(status);
  });

  const [fetchedState, setFetchedState] = useState<LoadState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch and decode embedded Excalidraw scene from the PNG URL once per diagram key.
  useEffect(() => {
    if (loadedKeyRef.current === diagramKey) return;
    if (initialPngUrl === null) {
      loadedKeyRef.current = diagramKey;
      lastSceneVersionRef.current = 0;
      lastBackgroundRef.current = null;
      notifyLoadStatus("ready");
      notifyReady(changeRevisionRef.current);
      return;
    }

    const controller = new AbortController();
    let previewUrl: string | undefined;
    let settled = false;

    void fetchDiagramScene(initialPngUrl, controller.signal).then((outcome) => {
      if (outcome.ok && outcome.mode === "readonly-image") {
        previewUrl = outcome.previewUrl;
        if (controller.signal.aborted) {
          URL.revokeObjectURL(previewUrl);
          return;
        }
        settled = true;
        loadedKeyRef.current = diagramKey;
        setFetchedState({ status: "readonly-image", key: diagramKey, previewUrl });
        notifyLoadStatus("ready");
        return;
      }
      if (controller.signal.aborted) return;
      settled = true;
      if (outcome.ok) {
        loadedKeyRef.current = diagramKey;
        lastSceneVersionRef.current = outcome.version;
        lastBackgroundRef.current = null;
        setFetchedState({
          status: "ready",
          key: diagramKey,
          initialData: outcome.initialData,
        });
        notifyLoadStatus("ready");
        notifyReady(changeRevisionRef.current);
      } else {
        setFetchedState({
          status: "error",
          key: diagramKey,
          message: outcome.message || gt`Failed to load diagram scene.`,
        });
        notifyLoadStatus("error");
      }
    });

    return () => {
      controller.abort();
      if (!settled && loadedKeyRef.current === diagramKey) {
        loadedKeyRef.current = null;
      }
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [diagramKey, initialPngUrl, gt]);

  const loadState: LoadState =
    initialPngUrl === null
      ? { status: "ready", key: diagramKey, initialData: { elements: [] } }
      : fetchedState?.key === diagramKey
        ? fetchedState
        : { status: "loading", key: diagramKey };

  const handleChange = (elements: SceneElements, appState: SceneAppState) => {
    const version = getSceneVersion(elements);
    const background = appState.viewBackgroundColor;
    if (lastBackgroundRef.current === null) {
      lastBackgroundRef.current = background;
    }
    const versionChanged = version !== lastSceneVersionRef.current;
    const backgroundChanged = background !== lastBackgroundRef.current;
    if (!versionChanged && !backgroundChanged) return;
    lastSceneVersionRef.current = version;
    lastBackgroundRef.current = background;
    changeRevisionRef.current += 1;
    onSceneChange?.(changeRevisionRef.current);
  };

  useImperativeHandle(canvasRef, () => {
    const exportPngBlob = async () => {
      if (loadState.status !== "ready") return null;
      const api = apiRef.current;
      if (!api) return null;
      const elements = api.getSceneElements();
      const sceneVersion = changeRevisionRef.current;
      const appState = api.getAppState();
      const files = api.getFiles();
      const blob = await exportToBlob({
        elements,
        appState: {
          ...appState,
          exportScale: 1,
          exportEmbedScene: true,
          exportWithBackground: true,
          theme,
        },
        files,
        maxWidthOrHeight: 2000,
        mimeType: "image/png",
      });
      return { blob, sceneVersion };
    };
    return {
      exportPngBlob,
      exportPngBase64: async () => {
        const result = await exportPngBlob();
        if (!result) return null;
        return { pngBase64: await blobToRawBase64(result.blob), sceneVersion: result.sceneVersion };
      },
    };
  }, [theme, loadState.status]);

  if (loadState.status === "readonly-image") {
    return (
      <img className="h-full w-full object-contain" src={loadState.previewUrl} alt={diagramKey} />
    );
  }

  if (loadState.status === "loading" || loadState.key !== diagramKey) {
    return (
      <div className="flex h-full min-h-80 w-full flex-col">
        <SakubanArtifactLoading label={gt`Loading diagram…`} />
      </div>
    );
  }
  if (loadState.status === "error") {
    return (
      <div className="flex h-full min-h-80 w-full items-center justify-center p-6">
        <div className="max-w-md">
          <SakubanInlineAlert
            variant="error"
            message={
              <T>
                Unable to load diagram: <Var>{loadState.message}</Var>
              </T>
            }
          />
        </div>
      </div>
    );
  }
  return (
    <div className="h-full min-h-80 w-full">
      <Excalidraw
        key={diagramKey}
        excalidrawAPI={(api) => {
          apiRef.current = api;
        }}
        initialData={loadState.initialData}
        theme={theme}
        viewModeEnabled={readOnly}
        onChange={handleChange}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            toggleTheme: false,
          },
        }}
      />
    </div>
  );
}
