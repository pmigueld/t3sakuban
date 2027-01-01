import "@excalidraw/excalidraw/index.css";

import { Excalidraw, exportToBlob, getSceneVersion, loadFromBlob } from "@excalidraw/excalidraw";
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

// Point Excalidraw at the self-hosted font assets emitted by excalidrawFontsPlugin()
// before the component mounts so Electron CSP never blocks CDN font requests.
(globalThis as Record<string, unknown>).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

type ExcalidrawProps = ComponentProps<typeof Excalidraw>;
type ExcalidrawApi = Parameters<NonNullable<ExcalidrawProps["excalidrawAPI"]>>[0];
type InitialData = NonNullable<ExcalidrawProps["initialData"]>;
type SceneElements = Parameters<typeof getSceneVersion>[0];

export interface SakubanExcalidrawCanvasHandle {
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
  | { readonly status: "ready"; readonly key: string; readonly initialData: InitialData }
  | { readonly status: "error"; readonly key: string; readonly message: string };

async function fetchDiagramScene(
  url: string,
  signal: AbortSignal,
): Promise<
  | { readonly ok: true; readonly initialData: InitialData; readonly version: number }
  | { readonly ok: false; readonly message: string }
> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) {
      return { ok: false, message: `HTTP ${response.status}` };
    }
    const blob = await response.blob();
    const restored = await loadFromBlob(blob, null, null);
    const version = getSceneVersion(restored.elements);
    return {
      ok: true,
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
}: SakubanExcalidrawCanvasProps) {
  const gt = useGT();
  const apiRef = useRef<ExcalidrawApi | null>(null);
  const lastSceneVersionRef = useRef<number>(0);
  const notifyReady = useEffectEvent((version: number) => {
    onReady?.(version);
  });

  const [fetchedState, setFetchedState] = useState<LoadState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch and decode embedded Excalidraw scene from the PNG URL whenever the selected diagram changes.
  useEffect(() => {
    if (initialPngUrl === null) {
      lastSceneVersionRef.current = 0;
      notifyReady(0);
      return;
    }

    const controller = new AbortController();

    void fetchDiagramScene(initialPngUrl, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.ok) {
        lastSceneVersionRef.current = outcome.version;
        setFetchedState({
          status: "ready",
          key: diagramKey,
          initialData: outcome.initialData,
        });
        notifyReady(outcome.version);
      } else {
        setFetchedState({
          status: "error",
          key: diagramKey,
          message: outcome.message || gt`Failed to load diagram scene.`,
        });
      }
    });

    return () => {
      controller.abort();
    };
  }, [diagramKey, initialPngUrl, gt]);

  const loadState: LoadState =
    initialPngUrl === null
      ? { status: "ready", key: diagramKey, initialData: { elements: [] } }
      : fetchedState?.key === diagramKey
        ? fetchedState
        : { status: "loading", key: diagramKey };

  const handleChange = (elements: SceneElements) => {
    const version = getSceneVersion(elements);
    if (version === lastSceneVersionRef.current) return;
    lastSceneVersionRef.current = version;
    onSceneChange?.(version);
  };

  useImperativeHandle(
    canvasRef,
    () => ({
      exportPngBase64: async () => {
        const api = apiRef.current;
        if (!api) return null;
        const elements = api.getSceneElements();
        const appState = api.getAppState();
        const files = api.getFiles();
        const blob = await exportToBlob({
          elements,
          appState: {
            ...appState,
            exportEmbedScene: true,
            exportWithBackground: true,
            theme,
          },
          files,
          mimeType: "image/png",
        });
        const pngBase64 = await blobToRawBase64(blob);
        return {
          pngBase64,
          sceneVersion: getSceneVersion(elements),
        };
      },
    }),
    [theme],
  );

  if (loadState.status === "loading" || loadState.key !== diagramKey) {
    return (
      <div className="flex h-full min-h-80 w-full items-center justify-center text-xs text-muted-foreground">
        <T>Loading diagram…</T>
      </div>
    );
  }

  if (loadState.status === "error") {
    return (
      <div
        role="alert"
        className="flex h-full min-h-80 w-full items-center justify-center p-6 text-xs text-destructive"
      >
        <T>
          Unable to load diagram: <Var>{loadState.message}</Var>
        </T>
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
