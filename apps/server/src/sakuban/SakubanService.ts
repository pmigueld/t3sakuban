// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; artifacts are described by a pure function.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodeZlib from "node:zlib";
import {
  type ChatAttachment,
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import {
  type SakubanArtifactKind,
  type SakubanCheckpointInput,
  type SakubanCheckpointResult,
  type SakubanCommit,
  type SakubanCompileContextInput,
  type SakubanCompileContextResult,
  type SakubanDeleteArtifactInput,
  type SakubanDeleteArtifactResult,
  type SakubanDeleteChapterInput,
  type SakubanDeleteChapterResult,
  type SakubanGetSectionHistoryInput,
  type SakubanGetThreadProposalsInput,
  type SakubanGetThreadSpecDiffInput,
  type SakubanGetThreadTelemetryInput,
  type SakubanGetWorkspaceInput,
  type SakubanGitState,
  SakubanOperationError,
  type SakubanPrepareLaunchInput,
  type SakubanPrepareLaunchResult,
  type SakubanProposalFile,
  type SakubanReadStatechartInput,
  type SakubanReadStatechartResult,
  type SakubanRenameChapterInput,
  type SakubanRenameChapterResult,
  type SakubanSectionHistoryResult,
  type SakubanSectionVersion,
  type SakubanSpecArtifact,
  type SakubanSpecFile,
  type SakubanThreadProposalsResult,
  type SakubanThreadRunTelemetry,
  type SakubanThreadSpecDiffResult,
  type SakubanThreadTelemetryResult,
  type SakubanWorkspaceSnapshot,
  type SakubanWriteChapterInput,
  type SakubanWriteChapterResult,
  type SakubanWriteDiagramInput,
  type SakubanWriteDiagramResult,
  type SakubanWriteStatechartInput,
  type SakubanWriteStatechartResult,
} from "@t3tools/contracts/sakuban";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  buildWorkspace,
  chapterKeyOf,
  comparePaths,
  compileContext as compileSakubanContext,
  diagramNameFromPath,
  diffCompiledContextBlocks,
  diffCompiledContexts,
  extractExcalidrawPngEnvelope,
  getSection,
  hashText,
  parseChapter,
  parseCompiledContextPrompt,
  parsePngDimensions,
  parseStatechartConfig,
  renamedChapterName,
  resolveStoredRef,
  rewriteLinkChapters,
  sectionInChapter,
  sectionSource,
  splitRef,
  statechartNameFromPath,
  summarizeExcalidrawScene,
} from "@t3tools/shared/sakuban";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  removeAttachmentFiles,
  resolveAttachmentPath,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";

const DEFAULT_SPEC_DIR = "spec";
const CONFIG_FILE_NAME = "sakuban.config.json";
const HISTORY_LIMIT = 40;
const GIT_TIMEOUT = "30 seconds";
const MAX_SCENE_BYTES = 16 * 1024 * 1024;
const MAX_STATECHART_BYTES = 1024 * 1024;
const MAX_GIT_CHAPTER_BYTES = 8 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = {
  diagram: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  statechart: MAX_STATECHART_BYTES,
} satisfies Record<SakubanArtifactKind, number>;
const MAX_CACHED_DIAGRAMS = 256;
/** Same as `maxBatchThreads`, the most threads one launch can start. */
const MAX_ATTACHMENT_COPIES = 20;
/** Same as `IMAGE_ATTACHMENT_MAX_EDGE` in client-runtime, which explains the provider limit. */
const MAX_ATTACHMENT_EDGE = 2000;

const SakubanConfigSchema = Schema.Struct({
  specDir: Schema.optional(Schema.String),
});
const decodeSakubanConfig = Schema.decodeUnknownOption(Schema.fromJsonString(SakubanConfigSchema));

const SNAPSHOT_AUTHOR_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3@local",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3@local",
};

export class SakubanService extends Context.Service<
  SakubanService,
  {
    readonly getWorkspace: (
      input: SakubanGetWorkspaceInput,
    ) => Effect.Effect<SakubanWorkspaceSnapshot, SakubanOperationError>;
    readonly writeChapter: (
      input: SakubanWriteChapterInput,
    ) => Effect.Effect<SakubanWriteChapterResult, SakubanOperationError>;
    readonly deleteChapter: (
      input: SakubanDeleteChapterInput,
    ) => Effect.Effect<SakubanDeleteChapterResult, SakubanOperationError>;
    readonly renameChapter: (
      input: SakubanRenameChapterInput,
    ) => Effect.Effect<SakubanRenameChapterResult, SakubanOperationError>;
    readonly writeDiagram: (
      input: SakubanWriteDiagramInput,
    ) => Effect.Effect<SakubanWriteDiagramResult, SakubanOperationError>;
    readonly readStatechart: (
      input: SakubanReadStatechartInput,
    ) => Effect.Effect<SakubanReadStatechartResult, SakubanOperationError>;
    readonly writeStatechart: (
      input: SakubanWriteStatechartInput,
    ) => Effect.Effect<SakubanWriteStatechartResult, SakubanOperationError>;
    readonly deleteArtifact: (
      input: SakubanDeleteArtifactInput,
    ) => Effect.Effect<SakubanDeleteArtifactResult, SakubanOperationError>;
    readonly compileContext: (
      input: SakubanCompileContextInput,
    ) => Effect.Effect<SakubanCompileContextResult, SakubanOperationError>;
    readonly prepareLaunch: (
      input: SakubanPrepareLaunchInput,
    ) => Effect.Effect<SakubanPrepareLaunchResult, SakubanOperationError>;
    readonly getThreadProposals: (
      input: SakubanGetThreadProposalsInput,
    ) => Effect.Effect<SakubanThreadProposalsResult, SakubanOperationError>;
    readonly getThreadSpecDiff: (
      input: SakubanGetThreadSpecDiffInput,
    ) => Effect.Effect<SakubanThreadSpecDiffResult, SakubanOperationError>;
    readonly getThreadTelemetry: (
      input: SakubanGetThreadTelemetryInput,
    ) => Effect.Effect<SakubanThreadTelemetryResult, SakubanOperationError>;
    readonly getSectionHistory: (
      input: SakubanGetSectionHistoryInput,
    ) => Effect.Effect<SakubanSectionHistoryResult, SakubanOperationError>;
    readonly checkpoint: (
      input: SakubanCheckpointInput,
    ) => Effect.Effect<SakubanCheckpointResult, SakubanOperationError>;
  }
>()("t3/sakuban/SakubanService") {}

function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/");
}

function normalizeSpecDir(raw: string): string | null {
  const trimmed = toPosixPath(raw.trim()).replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed.startsWith("/")) return null;
  const segments = trimmed.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."))) {
    return null;
  }
  return segments.join("/");
}

type SpecEntryKind = "chapter" | SakubanArtifactKind;

function specEntryKind(relPath: string): SpecEntryKind | null {
  if (relPath.endsWith(".md")) return "chapter";
  if (relPath.endsWith(".png")) return "diagram";
  if (relPath.endsWith(".machine.json")) return "statechart";
  return null;
}

function parseSpecRelPath(
  raw: string,
): { readonly relPath: string; readonly kind: SpecEntryKind } | null {
  const relPath = toPosixPath(raw.trim());
  const kind = specEntryKind(relPath);
  if (kind === null || relPath.split("/").some((seg) => !seg || seg.startsWith("."))) return null;
  return { relPath, kind };
}

function readExcalidrawScene(bytes: Uint8Array): unknown {
  const envelope = extractExcalidrawPngEnvelope(bytes);
  if (envelope === null) return null;
  if (envelope.kind === "text" && envelope.text.length > MAX_SCENE_BYTES) return null;
  try {
    return JSON.parse(
      envelope.kind === "text"
        ? envelope.text
        : NodeZlib.inflateSync(envelope.data, { maxOutputLength: MAX_SCENE_BYTES }).toString(
            "utf8",
          ),
    );
  } catch {
    return null;
  }
}

function isAttachablePng(bytes: Uint8Array): boolean {
  const size = parsePngDimensions(bytes);
  return size !== null && Math.max(size.width, size.height) <= MAX_ATTACHMENT_EDGE;
}

interface ArtifactSource {
  readonly specDir: string;
  readonly relPath: string;
  readonly kind: SakubanArtifactKind;
  readonly bytes: Uint8Array;
  readonly mtimeMs: number;
}

function describeArtifact(source: ArtifactSource): SakubanSpecArtifact {
  const { specDir, relPath, kind, bytes, mtimeMs } = source;
  const file = { kind, path: relPath, sizeBytes: bytes.byteLength, mtimeMs };
  if (kind === "statechart") {
    const content = new TextDecoder().decode(bytes);
    const hash = hashText(content);
    const fallbackId = relPath.slice(relPath.lastIndexOf("/") + 1).replace(/\.machine\.json$/, "");
    const parsed = parseStatechartConfig(content, fallbackId);
    return {
      ...file,
      name: statechartNameFromPath(relPath),
      hash,
      contextHash: parsed.ok ? parsed.contextHash : hash,
      summaryText: parsed.ok ? parsed.canonicalJson : content,
    };
  }
  const name = diagramNameFromPath(relPath);
  const repoPath = `${specDir}/${relPath}`;
  const hash = NodeCrypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const dimensions = parsePngDimensions(bytes);
  const scene = readExcalidrawScene(bytes);
  const { contextHash, summaryText } =
    scene === null
      ? { contextHash: hash, summaryText: `Diagram: ${name}\nSource: ${repoPath}` }
      : summarizeExcalidrawScene(scene, name, repoPath);
  return {
    ...file,
    name,
    hash,
    contextHash,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    summaryText,
  };
}

function isContainedIn(path: Path.Path, root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function parsePorcelainPath(line: string): string | null {
  if (line.length < 4) return null;
  let rest = line.slice(3).trim();
  const arrow = rest.lastIndexOf(" -> ");
  if (arrow !== -1) rest = rest.slice(arrow + 4).trim();
  if (rest.startsWith('"') && rest.endsWith('"')) {
    rest = rest.slice(1, -1);
  }
  return rest ? toPosixPath(rest) : null;
}

function toSpecRelPath(repoRelPath: string, specDir: string): string {
  const prefix = `${specDir}/`;
  return repoRelPath.startsWith(prefix) ? repoRelPath.slice(prefix.length) : repoRelPath;
}

interface SpecEntry {
  readonly absPath: string;
  readonly relPath: string;
  readonly kind: SpecEntryKind;
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const hostResources = yield* Effect.serviceOption(HostResources.HostResources);
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileLocks = yield* KeyedLock.make<string>();

  const runGit = Effect.fnUntraced(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    env?: NodeJS.ProcessEnv,
  ) {
    return yield* processRunner
      .run({
        command: "git",
        args,
        cwd,
        timeout: GIT_TIMEOUT,
        ...(env === undefined ? {} : { env }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: "Failed to execute git command.",
              code: "git_error",
              cause,
            }),
        ),
      );
  });

  const resolveProjectRoot = Effect.fnUntraced(function* (
    projectId: SakubanGetWorkspaceInput["projectId"],
  ) {
    const project = yield* projects.getById(projectId).pipe(
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: "Failed to load project.",
            code: "project_lookup_failed",
            cause,
          }),
      ),
    );
    if (Option.isNone(project)) {
      return yield* new SakubanOperationError({
        message: `Project ${projectId} was not found.`,
        code: "project_not_found",
      });
    }
    return project.value.workspaceRoot;
  });

  const readSpecDir = Effect.fnUntraced(function* (workspaceRoot: string) {
    const configPath = path.join(workspaceRoot, CONFIG_FILE_NAME);
    const raw = yield* fileSystem.readFileString(configPath).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return DEFAULT_SPEC_DIR;
    const decoded = decodeSakubanConfig(raw);
    if (Option.isSome(decoded) && decoded.value.specDir !== undefined) {
      const normalized = normalizeSpecDir(decoded.value.specDir);
      if (normalized !== null) return normalized;
    }
    return DEFAULT_SPEC_DIR;
  });

  const realPathOrFallback = Effect.fnUntraced(function* (target: string) {
    return yield* fileSystem
      .realPath(target)
      .pipe(Effect.orElseSucceed(() => path.resolve(target)));
  });

  const nearestExistingRealPath = Effect.fnUntraced(function* (target: string) {
    let current = path.resolve(target);
    while (true) {
      const exists = yield* fileSystem.exists(current).pipe(Effect.orElseSucceed(() => false));
      if (exists) {
        return yield* realPathOrFallback(current);
      }
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  });

  const resolveContainedSpecPath = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
    rawRelPath: string,
    kinds: ReadonlyArray<SpecEntryKind> = ["chapter"],
  ) {
    const entry = parseSpecRelPath(rawRelPath);
    if (entry === null || !kinds.includes(entry.kind)) {
      return yield* new SakubanOperationError({
        message: `Invalid ${kinds.join(" or ")} path '${rawRelPath}'.`,
        code: "invalid_path",
      });
    }
    const { relPath, kind } = entry;
    const specRoot = path.resolve(workspaceRoot, specDir);
    const absPath = path.resolve(specRoot, relPath);
    if (!isContainedIn(path, specRoot, absPath)) {
      return yield* new SakubanOperationError({
        message: `Spec path '${rawRelPath}' escapes the spec directory.`,
        code: "invalid_path",
      });
    }
    const realWorkspace = yield* realPathOrFallback(workspaceRoot);
    const specRootExists = yield* fileSystem
      .exists(specRoot)
      .pipe(Effect.orElseSucceed(() => false));
    const realSpecRoot = specRootExists
      ? yield* realPathOrFallback(specRoot)
      : path.resolve(realWorkspace, specDir);
    if (!isContainedIn(path, realWorkspace, realSpecRoot)) {
      return yield* new SakubanOperationError({
        message: "Spec directory escapes the workspace root.",
        code: "invalid_path",
      });
    }
    const targetExists = yield* fileSystem.exists(absPath).pipe(Effect.orElseSucceed(() => false));
    const checkedReal = targetExists
      ? yield* realPathOrFallback(absPath)
      : yield* nearestExistingRealPath(path.dirname(absPath));
    const containmentRoot = specRootExists ? realSpecRoot : realWorkspace;
    if (!isContainedIn(path, containmentRoot, checkedReal)) {
      return yield* new SakubanOperationError({
        message: `Spec path '${rawRelPath}' escapes the spec directory via symlink.`,
        code: "invalid_path",
      });
    }
    if (kind !== "chapter") {
      // Collection skips symlinks, so an artifact written through one would never be listed.
      let segment = specRoot;
      for (const name of relPath.split("/")) {
        segment = path.join(segment, name);
        const info = yield* fileSystem.lstat(segment).pipe(Effect.orElseSucceed(() => null));
        if (info?.type === "SymbolicLink") {
          return yield* new SakubanOperationError({
            message: `Spec path '${rawRelPath}' goes through a symlink.`,
            code: "invalid_path",
          });
        }
      }
    }
    return { specDir, relPath, kind, specRoot, absPath };
  });

  /** Stable whether or not the file exists yet; folds case because macOS and Windows do. */
  const fileLockKey = Effect.fnUntraced(function* (absPath: string) {
    let existing = path.dirname(absPath);
    while (!(yield* fileSystem.exists(existing).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(existing);
      if (parent === existing) break;
      existing = parent;
    }
    const realParent = yield* realPathOrFallback(existing);
    return path.join(realParent, path.relative(existing, absPath)).normalize("NFC").toLowerCase();
  });

  /** Sorted and deduplicated, because the locks are neither ordered nor reentrant. */
  const withFileLocks = <A, E, R>(
    absPaths: ReadonlyArray<string>,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.forEach(absPaths, fileLockKey).pipe(
      Effect.flatMap((keys) =>
        [...new Set(keys)]
          .sort()
          .reduceRight((inner, key) => fileLocks.withLock(key, inner), effect),
      ),
    );

  const resolveProjectSpecPath = Effect.fnUntraced(function* (
    input: { readonly projectId: SakubanGetWorkspaceInput["projectId"]; readonly path: string },
    kinds: ReadonlyArray<SpecEntryKind>,
  ) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    return yield* resolveContainedSpecPath(workspaceRoot, specDir, input.path, kinds);
  });

  const readSpecFile = Effect.fnUntraced(function* (
    absPath: string,
    relPath: string,
  ): Effect.fn.Return<SakubanSpecFile | null, SakubanOperationError> {
    const exists = yield* fileSystem.exists(absPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return null;
    const [content, info] = yield* Effect.all([
      fileSystem.readFileString(absPath),
      fileSystem.stat(absPath),
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: `Failed to read chapter '${relPath}'.`,
            code: "io_error",
            cause,
          }),
      ),
    );
    const mtimeMs = Option.match(info.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    return {
      path: relPath,
      content,
      hash: hashText(content),
      mtimeMs,
    };
  });

  const readArtifact = Effect.fnUntraced(function* (target: {
    readonly specDir: string;
    readonly relPath: string;
    readonly absPath: string;
    readonly kind: SpecEntryKind;
  }): Effect.fn.Return<
    {
      readonly artifact: SakubanSpecArtifact;
      readonly bytes: Uint8Array;
      readonly info: FileSystem.File.Info;
    } | null,
    SakubanOperationError
  > {
    const { specDir, relPath, absPath, kind } = target;
    if (kind === "chapter") return null;
    const exists = yield* fileSystem.exists(absPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return null;
    const toReadError = (cause: unknown) =>
      new SakubanOperationError({
        message: `Failed to read ${kind} '${relPath}'.`,
        code: "io_error",
        cause,
      });
    // Stat first: it bounds the read, and a write in between leaves older metadata that the
    // diagram cache will not match again.
    const info = yield* fileSystem.stat(absPath).pipe(Effect.mapError(toReadError));
    if (Number(info.size) > MAX_ARTIFACT_BYTES[kind]) {
      return yield* new SakubanOperationError({
        message: `The ${kind} '${relPath}' is larger than ${MAX_ARTIFACT_BYTES[kind] / 1024 / 1024} MiB.`,
        code: "artifact_too_large",
      });
    }
    const bytes = yield* fileSystem.readFile(absPath).pipe(Effect.mapError(toReadError));
    const mtimeMs = Option.match(info.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    return { artifact: describeArtifact({ specDir, relPath, kind, bytes, mtimeMs }), bytes, info };
  });

  const writeFileAtomic = Effect.fnUntraced(function* (
    absPath: string,
    content: string | Uint8Array,
  ) {
    const dir = path.dirname(absPath);
    yield* fileSystem.makeDirectory(dir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: "Failed to create spec directory.",
            code: "io_error",
            cause,
          }),
      ),
    );
    const tmpPath = `${absPath}.tmp-${yield* secureRandom.uuidV4()}`;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    yield* fileSystem.writeFile(tmpPath, bytes).pipe(
      Effect.andThen(fileSystem.rename(tmpPath, absPath)),
      Effect.onError(() => fileSystem.remove(tmpPath).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: "Failed to write spec file.",
            code: "io_error",
            cause,
          }),
      ),
    );
  });

  /** A missing spec directory does not escape; a symlink out of the workspace does. */
  const specDirEscapes = Effect.fnUntraced(function* (workspaceRoot: string, specDir: string) {
    const specRoot = path.resolve(workspaceRoot, specDir);
    const exists = yield* fileSystem.exists(specRoot).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return false;
    const realWorkspaceRoot = yield* realPathOrFallback(workspaceRoot);
    return !isContainedIn(path, realWorkspaceRoot, yield* realPathOrFallback(specRoot));
  });

  const listSpecEntries = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
  ): Effect.fn.Return<Array<SpecEntry>, SakubanOperationError> {
    const specRoot = path.resolve(workspaceRoot, specDir);
    const exists = yield* fileSystem.exists(specRoot).pipe(Effect.orElseSucceed(() => false));
    if (!exists || (yield* specDirEscapes(workspaceRoot, specDir))) return [];
    const realSpecRoot = yield* realPathOrFallback(specRoot);
    const visitedDirs = new Set<string>([realSpecRoot]);
    const results: Array<SpecEntry> = [];
    const walk = Effect.fnUntraced(function* (
      dir: string,
      relPrefix: string,
    ): Effect.fn.Return<void, SakubanOperationError> {
      const entries = yield* fileSystem.readDirectory(dir).pipe(
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: "Failed to read spec directory.",
              code: "io_error",
              cause,
            }),
        ),
      );
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        const absEntry = path.join(dir, entry);
        const relEntry = relPrefix ? `${relPrefix}/${entry}` : entry;
        const realEntry = yield* realPathOrFallback(absEntry);
        if (!isContainedIn(path, realSpecRoot, realEntry)) continue;
        const stat = yield* fileSystem.lstat(absEntry).pipe(Effect.orElseSucceed(() => null));
        if (stat === null || stat.type === "SymbolicLink") continue;
        if (stat.type === "Directory") {
          if (visitedDirs.has(realEntry)) continue;
          visitedDirs.add(realEntry);
          yield* walk(absEntry, relEntry);
        } else if (stat.type === "File") {
          const relPath = toPosixPath(relEntry);
          const parsed = parseSpecRelPath(relPath);
          // A name with outer spaces cannot be sent, and would fail the whole workspace read.
          if (parsed?.relPath === relPath) results.push({ absPath: absEntry, ...parsed });
        }
      }
    });
    yield* walk(specRoot, "");
    results.sort((a, b) => comparePaths(a.relPath, b.relPath));
    return results;
  });

  const collectTextFiles = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
    kinds: ReadonlyArray<"chapter" | "statechart">,
  ) {
    const files: Array<SakubanSpecFile> = [];
    const oversizedPaths: Array<string> = [];
    for (const { absPath, relPath, kind } of yield* listSpecEntries(workspaceRoot, specDir)) {
      if (kind === "diagram" || !kinds.includes(kind)) continue;
      if (kind === "statechart") {
        const info = yield* fileSystem.stat(absPath).pipe(Effect.orElseSucceed(() => null));
        if (info !== null && Number(info.size) > MAX_STATECHART_BYTES) {
          oversizedPaths.push(relPath);
          continue;
        }
      }
      const file = yield* readSpecFile(absPath, relPath);
      if (file !== null) files.push(file);
    }
    return { files, oversizedPaths };
  });

  const diagramMetadataCache = new Map<
    string,
    {
      readonly ino: bigint | null;
      readonly specDir: string;
      readonly artifact: SakubanSpecArtifact;
    }
  >();

  const readArtifactDescriptor = Effect.fnUntraced(function* (target: {
    readonly specDir: string;
    readonly relPath: string;
    readonly absPath: string;
    readonly kind: SpecEntryKind;
  }): Effect.fn.Return<SakubanSpecArtifact | null, SakubanOperationError> {
    // One oversized file must not fail the whole workspace read.
    const readListed = readArtifact(target).pipe(
      Effect.catchIf(
        (error) => error.code === "artifact_too_large",
        () => Effect.succeed(null),
      ),
    );
    if (target.kind === "diagram") {
      const info = yield* fileSystem.stat(target.absPath).pipe(Effect.orElseSucceed(() => null));
      if (info === null) {
        diagramMetadataCache.delete(target.absPath);
        return null;
      }
      const mtimeMs = Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      });
      const sizeBytes = Number(info.size);
      const cached = diagramMetadataCache.get(target.absPath);
      if (
        cached !== undefined &&
        cached.ino === Option.getOrNull(info.ino) &&
        cached.artifact.mtimeMs === mtimeMs &&
        cached.artifact.sizeBytes === sizeBytes &&
        cached.specDir === target.specDir &&
        cached.artifact.path === target.relPath
      ) {
        // Insertion order is the eviction order, so move the entry to the end.
        diagramMetadataCache.delete(target.absPath);
        diagramMetadataCache.set(target.absPath, cached);
        return cached.artifact;
      }
      diagramMetadataCache.delete(target.absPath);
      const read = yield* readListed;
      if (read === null) return null;
      if (diagramMetadataCache.size >= MAX_CACHED_DIAGRAMS) {
        const oldestKey = diagramMetadataCache.keys().next().value;
        if (oldestKey !== undefined) diagramMetadataCache.delete(oldestKey);
      }
      diagramMetadataCache.set(target.absPath, {
        ino: Option.getOrNull(read.info.ino),
        specDir: target.specDir,
        artifact: read.artifact,
      });
      return read.artifact;
    }
    return (yield* readListed)?.artifact ?? null;
  });

  const collectSpecEntries = Effect.fnUntraced(function* (workspaceRoot: string, specDir: string) {
    const files: Array<SakubanSpecFile> = [];
    const artifacts: Array<SakubanSpecArtifact> = [];
    for (const entry of yield* listSpecEntries(workspaceRoot, specDir)) {
      if (entry.kind === "chapter") {
        const file = yield* readSpecFile(entry.absPath, entry.relPath);
        if (file !== null) files.push(file);
      } else {
        const artifact = yield* readArtifactDescriptor({ ...entry, specDir });
        if (artifact !== null) artifacts.push(artifact);
      }
    }
    return { files, artifacts };
  });

  const inspectGitState = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
  ): Effect.fn.Return<{ readonly hasGit: boolean; readonly git: SakubanGitState | null }> {
    const inside = yield* runGit(workspaceRoot, ["rev-parse", "--is-inside-work-tree"]).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (inside === null || inside.code !== 0 || inside.stdout.trim() !== "true") {
      return { hasGit: false, git: null };
    }
    const [branchOut, headOut, statusOut] = yield* Effect.all([
      runGit(workspaceRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]).pipe(
        Effect.orElseSucceed(() => null),
      ),
      runGit(workspaceRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).pipe(
        Effect.orElseSucceed(() => null),
      ),
      runGit(workspaceRoot, ["status", "--porcelain", "-uall", "--", specDir]).pipe(
        Effect.orElseSucceed(() => null),
      ),
    ]);
    const branch =
      branchOut !== null && branchOut.code === 0 && branchOut.stdout.trim()
        ? branchOut.stdout.trim()
        : null;
    const head =
      headOut !== null && headOut.code === 0 && headOut.stdout.trim()
        ? headOut.stdout.trim()
        : null;
    const dirtySpecFiles: Array<string> = [];
    if (statusOut !== null && statusOut.code === 0) {
      for (const line of statusOut.stdout.split(/\r?\n/)) {
        const parsed = parsePorcelainPath(line);
        if (parsed !== null && specEntryKind(parsed) !== null) {
          dirtySpecFiles.push(toSpecRelPath(parsed, specDir));
        }
      }
    }
    dirtySpecFiles.sort(comparePaths);
    return {
      hasGit: true,
      git: {
        branch,
        head,
        dirtySpecFiles,
      },
    };
  });

  /** Skips what collection skips (symlinks, dot-paths), so neither looks deleted by comparison. */
  const listTrackedSpecFiles = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
    ref: string,
  ) {
    const ls = yield* runGit(workspaceRoot, ["ls-tree", "-r", "-z", ref, "--", specDir]).pipe(
      Effect.orElseSucceed(() => null),
    );
    const tracked: Array<{
      readonly repoPath: string;
      readonly relPath: string;
      readonly kind: SpecEntryKind;
    }> = [];
    if (ls === null || ls.code !== 0) return tracked;
    for (const entry of ls.stdout.split("\0")) {
      const tabIndex = entry.indexOf("\t");
      if (tabIndex === -1) continue;
      const mode = entry.slice(0, entry.indexOf(" "));
      if (mode !== "100644" && mode !== "100755") continue;
      const repoPath = entry.slice(tabIndex + 1);
      if (!repoPath.startsWith(`${specDir}/`)) continue;
      const parsed = parseSpecRelPath(repoPath.slice(specDir.length + 1));
      if (parsed !== null) tracked.push({ repoPath, ...parsed });
    }
    return tracked;
  });

  const readGitSpecMap = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
    ref: string,
  ): Effect.fn.Return<{
    readonly files: Map<string, string>;
    readonly skippedPaths: Set<string>;
  }> {
    const files = new Map<string, string>();
    const skippedPaths = new Set<string>();
    for (const entry of yield* listTrackedSpecFiles(workspaceRoot, specDir, ref)) {
      if (entry.kind === "diagram") continue;
      const maxBytes = entry.kind === "statechart" ? MAX_STATECHART_BYTES : MAX_GIT_CHAPTER_BYTES;
      const blob = yield* readGitBlob(workspaceRoot, `${ref}:./${entry.repoPath}`, maxBytes);
      if (blob === null) {
        skippedPaths.add(entry.relPath);
        continue;
      }
      files.set(entry.relPath, blob.toString("utf8"));
    }
    return { files, skippedPaths };
  });

  /** Null when the blob is missing or over the limit, which also stops git. */
  const readGitBlob = Effect.fnUntraced(function* (
    workspaceRoot: string,
    object: string,
    maxBytes: number,
  ) {
    const chunks: Array<Uint8Array> = [];
    // The runner only returns decoded text, which would corrupt a PNG, so take the raw chunks.
    const blob = yield* processRunner
      .run({
        command: "git",
        args: ["cat-file", "blob", object],
        cwd: workspaceRoot,
        timeout: GIT_TIMEOUT,
        maxOutputBytes: maxBytes,
        outputMode: "error",
        onStdoutChunk: (chunk) => void chunks.push(chunk),
      })
      .pipe(Effect.orElseSucceed(() => null));
    return blob === null || blob.code !== 0 ? null : Buffer.concat(chunks);
  });

  const readGitSpecEntries = Effect.fnUntraced(function* (
    workspaceRoot: string,
    specDir: string,
    ref: string,
  ) {
    const files: Array<SakubanSpecFile> = [];
    const artifacts: Array<SakubanSpecArtifact> = [];
    for (const { repoPath, relPath, kind } of yield* listTrackedSpecFiles(
      workspaceRoot,
      specDir,
      ref,
    )) {
      const bytes = yield* readGitBlob(
        workspaceRoot,
        `${ref}:./${repoPath}`,
        kind === "chapter" ? MAX_GIT_CHAPTER_BYTES : MAX_ARTIFACT_BYTES[kind],
      );
      if (bytes === null) continue;
      if (kind === "chapter") {
        const content = new TextDecoder().decode(bytes);
        files.push({ path: relPath, content, hash: hashText(content), mtimeMs: 0 });
      } else {
        artifacts.push(describeArtifact({ specDir, relPath, kind, bytes, mtimeMs: 0 }));
      }
    }
    return { files, artifacts };
  });

  const createSnapshotCommit = Effect.fn("SakubanService.createSnapshotCommit")(function* (
    workspaceRoot: string,
    specDir: string,
    headCommit: string,
  ) {
    const tmpIndex = path.join(NodeOS.tmpdir(), `t3-sakuban-index-${yield* secureRandom.uuidV4()}`);
    const indexEnv: NodeJS.ProcessEnv = {
      ...SNAPSHOT_AUTHOR_ENV,
      GIT_INDEX_FILE: tmpIndex,
    };
    return yield* Effect.gen(function* () {
      const readTree = yield* runGit(workspaceRoot, ["read-tree", headCommit], indexEnv);
      if (readTree.code !== 0) {
        return yield* new SakubanOperationError({
          message: "Failed to initialize temporary git index for spec snapshot.",
          code: "git_error",
        });
      }

      const currentRepoPaths = new Set<string>();
      // From disk, not the workspace snapshot: that omits oversized artifacts, which would then be
      // deleted from the thread's checkout.
      for (const { absPath, relPath } of yield* listSpecEntries(workspaceRoot, specDir)) {
        const repoRelPath = `${specDir}/${relPath}`;
        currentRepoPaths.add(repoRelPath);
        const hashed = yield* runGit(workspaceRoot, ["hash-object", "-w", "--", absPath], indexEnv);
        const blobSha = hashed.stdout.trim();
        if (hashed.code !== 0 || !blobSha) {
          return yield* new SakubanOperationError({
            message: `Failed to hash spec file '${relPath}' for snapshot.`,
            code: "git_error",
          });
        }
        const updated = yield* runGit(
          workspaceRoot,
          ["update-index", "--add", "--cacheinfo", `100644,${blobSha},${repoRelPath}`],
          indexEnv,
        );
        if (updated.code !== 0) {
          return yield* new SakubanOperationError({
            message: `Failed to stage spec file '${relPath}' in snapshot index.`,
            code: "git_error",
          });
        }
      }

      for (const { repoPath: tracked } of yield* listTrackedSpecFiles(
        workspaceRoot,
        specDir,
        headCommit,
      )) {
        if (currentRepoPaths.has(tracked)) continue;
        const removed = yield* runGit(
          workspaceRoot,
          ["update-index", "--force-remove", "--", tracked],
          indexEnv,
        );
        if (removed.code !== 0) {
          return yield* new SakubanOperationError({
            message: `Failed to remove deleted spec file '${tracked}' from snapshot index.`,
            code: "git_error",
          });
        }
      }

      const treeOut = yield* runGit(workspaceRoot, ["write-tree"], indexEnv);
      const treeSha = treeOut.stdout.trim();
      if (treeOut.code !== 0 || !treeSha) {
        return yield* new SakubanOperationError({
          message: "Failed to write git tree for spec snapshot.",
          code: "git_error",
        });
      }

      const commitOut = yield* runGit(
        workspaceRoot,
        ["commit-tree", treeSha, "-p", headCommit, "-m", "t3: sakuban spec snapshot"],
        indexEnv,
      );
      const commitSha = commitOut.stdout.trim();
      if (commitOut.code !== 0 || !commitSha) {
        return yield* new SakubanOperationError({
          message: "Failed to create spec snapshot commit.",
          code: "git_error",
        });
      }

      const shortId = `${commitSha.slice(0, 8)}-${(yield* secureRandom.uuidV4()).slice(0, 8)}`;
      const snapshotRef = `refs/t3/sakuban-snapshots/${shortId}`;
      const updateRef = yield* runGit(workspaceRoot, ["update-ref", snapshotRef, commitSha]);
      if (updateRef.code !== 0) {
        return yield* new SakubanOperationError({
          message: "Failed to record spec snapshot ref.",
          code: "git_error",
        });
      }

      return { snapshotRef, commitSha };
    }).pipe(Effect.ensuring(fileSystem.remove(tmpIndex).pipe(Effect.ignore)));
  });

  const getWorkspace: SakubanService["Service"]["getWorkspace"] = Effect.fn(
    "SakubanService.getWorkspace",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const [{ files, artifacts }, gitInfo] = yield* Effect.all([
      collectSpecEntries(workspaceRoot, specDir),
      inspectGitState(workspaceRoot, specDir),
    ]);
    return {
      projectId: input.projectId,
      specDir,
      hasGit: gitInfo.hasGit,
      git: gitInfo.git,
      files,
      artifacts,
    };
  });

  const writeChapter: SakubanService["Service"]["writeChapter"] = Effect.fn(
    "SakubanService.writeChapter",
  )(function* (input) {
    const { relPath, absPath } = yield* resolveProjectSpecPath(input, ["chapter"]);
    const locked = Effect.gen(function* (): Effect.fn.Return<
      SakubanWriteChapterResult,
      SakubanOperationError
    > {
      const current = yield* readSpecFile(absPath, relPath);
      if (current === null) {
        if (input.baseHash !== null) {
          return { status: "conflict", current: null };
        }
      } else if (input.baseHash !== current.hash) {
        return { status: "conflict", current };
      }
      yield* writeFileAtomic(absPath, input.content);
      const written = yield* readSpecFile(absPath, relPath);
      if (written === null) {
        return yield* new SakubanOperationError({
          message: `Written chapter '${relPath}' could not be read back.`,
          code: "io_error",
        });
      }
      return { status: "ok", file: written };
    });
    return yield* withFileLocks([absPath], locked);
  });

  const deleteChapter: SakubanService["Service"]["deleteChapter"] = Effect.fn(
    "SakubanService.deleteChapter",
  )(function* (input) {
    const { relPath, absPath } = yield* resolveProjectSpecPath(input, ["chapter"]);
    const locked = Effect.gen(function* (): Effect.fn.Return<
      SakubanDeleteChapterResult,
      SakubanOperationError
    > {
      const current = yield* readSpecFile(absPath, relPath);
      if (current === null) {
        return { status: "conflict", current: null };
      }
      if (current.hash !== input.baseHash) {
        return { status: "conflict", current };
      }
      yield* fileSystem.remove(absPath).pipe(
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: `Failed to delete chapter '${relPath}'.`,
              code: "io_error",
              cause,
            }),
        ),
      );
      return { status: "ok" };
    });
    return yield* withFileLocks([absPath], locked);
  });

  const renameChapter: SakubanService["Service"]["renameChapter"] = Effect.fn(
    "SakubanService.renameChapter",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const from = yield* resolveContainedSpecPath(workspaceRoot, specDir, input.fromPath);
    const to = yield* resolveContainedSpecPath(workspaceRoot, specDir, input.toPath);
    if (from.relPath === to.relPath) {
      return yield* new SakubanOperationError({
        message: "Source and destination chapter paths are identical.",
        code: "invalid_path",
      });
    }
    const move = Effect.gen(function* () {
      const [fromExists, toExists] = yield* Effect.all([
        fileSystem.exists(from.absPath).pipe(Effect.orElseSucceed(() => false)),
        fileSystem.exists(to.absPath).pipe(Effect.orElseSucceed(() => false)),
      ]);
      if (!fromExists) {
        return yield* new SakubanOperationError({
          message: `Chapter '${from.relPath}' does not exist.`,
          code: "not_found",
        });
      }
      if (toExists) {
        return yield* new SakubanOperationError({
          message: `Chapter '${to.relPath}' already exists.`,
          code: "already_exists",
        });
      }
      yield* fileSystem.makeDirectory(path.dirname(to.absPath), { recursive: true }).pipe(
        Effect.andThen(fileSystem.rename(from.absPath, to.absPath)),
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: `Failed to rename chapter '${from.relPath}' to '${to.relPath}'.`,
              code: "io_error",
              cause,
            }),
        ),
      );
    });
    yield* withFileLocks([from.absPath, to.absPath], move);

    const { files } = yield* collectTextFiles(workspaceRoot, specDir, ["chapter"]);
    const fromKey = chapterKeyOf(from.relPath);
    const toKey = chapterKeyOf(to.relPath);
    const oldKeys = files.map((file) =>
      file.path === to.relPath ? fromKey : chapterKeyOf(file.path),
    );
    const rewrittenPaths: Array<string> = [];
    const updatedFiles: Array<SakubanSpecFile> = [];

    const rewriteLinks = (content: string) =>
      rewriteLinkChapters(content, (name) => renamedChapterName(oldKeys, name, fromKey, toKey));

    // One lock at a time, after the move released its own: two renames that each link to the
    // other's chapter would deadlock otherwise.
    for (const file of files) {
      if (rewriteLinks(file.content) === file.content) {
        updatedFiles.push(file);
        continue;
      }
      const abs = path.resolve(from.specRoot, file.path);
      const rewriteFile = Effect.gen(function* () {
        const latest = yield* readSpecFile(abs, file.path);
        if (latest === null) return null;
        const content = rewriteLinks(latest.content);
        if (content === latest.content) return latest;
        yield* writeFileAtomic(abs, content);
        rewrittenPaths.push(file.path);
        return (
          (yield* readSpecFile(abs, file.path)) ?? { ...latest, content, hash: hashText(content) }
        );
      });
      const updated = yield* withFileLocks([abs], rewriteFile);
      if (updated !== null) updatedFiles.push(updated);
    }

    return {
      files: updatedFiles,
      rewrittenPaths,
    };
  });

  /** Only pending uploads qualify: any other id belongs to a thread. */
  const resolvePendingUpload = Effect.fnUntraced(function* (attachmentId: ChatAttachmentId) {
    const stagedPath =
      Option.isSome(serverConfig) &&
      parseThreadSegmentFromAttachmentId(attachmentId) === PENDING_ATTACHMENT_THREAD_SEGMENT
        ? resolveAttachmentPathById({
            attachmentsDir: serverConfig.value.attachmentsDir,
            attachmentId,
          })
        : null;
    if (stagedPath === null) {
      return yield* new SakubanOperationError({
        message: "The uploaded diagram image was not found. It may have expired.",
        code: "attachment_not_found",
      });
    }
    return stagedPath;
  });

  const readPendingUpload = Effect.fnUntraced(function* (stagedPath: string) {
    const toReadError = (cause: unknown) =>
      new SakubanOperationError({
        message: "Failed to read the uploaded diagram image.",
        code: "io_error",
        cause,
      });
    const info = yield* fileSystem.stat(stagedPath).pipe(Effect.mapError(toReadError));
    if (Number(info.size) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return null;
    return yield* fileSystem.readFile(stagedPath).pipe(Effect.mapError(toReadError));
  });

  const decodeInlinePng = (pngBase64: string) =>
    // Base64 holds 3 bytes in 4 characters; refuse before decoding an oversized payload.
    pngBase64.length > Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4
      ? null
      : Buffer.from(pngBase64, "base64");

  const writeDiagram: SakubanService["Service"]["writeDiagram"] = Effect.fn(
    "SakubanService.writeDiagram",
  )(function* (input) {
    const target = yield* resolveProjectSpecPath(input, ["diagram"]);
    const { uploadAttachmentId, pngBase64 } = input;
    if ((uploadAttachmentId === undefined) === (pngBase64 === undefined)) {
      return yield* new SakubanOperationError({
        message: "Provide either an uploaded image or inline PNG data for the diagram.",
        code: "invalid_diagram",
      });
    }
    const stagedPath =
      uploadAttachmentId === undefined ? null : yield* resolvePendingUpload(uploadAttachmentId);
    const discardUpload =
      stagedPath === null
        ? Effect.void
        : removeAttachmentFiles(fileSystem, stagedPath).pipe(Effect.ignore);
    const bytes =
      stagedPath !== null ? yield* readPendingUpload(stagedPath) : decodeInlinePng(pngBase64 ?? "");
    if (bytes === null || bytes.byteLength > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      yield* discardUpload;
      return yield* new SakubanOperationError({
        message: "Diagram images can be up to 10 MiB.",
        code: "invalid_diagram",
      });
    }
    if (parsePngDimensions(bytes) === null) {
      yield* discardUpload;
      return yield* new SakubanOperationError({
        message: `Diagram '${target.relPath}' is not a valid PNG image.`,
        code: "invalid_diagram",
      });
    }
    const locked = Effect.gen(function* (): Effect.fn.Return<
      SakubanWriteDiagramResult,
      SakubanOperationError
    > {
      const current = (yield* readArtifact(target))?.artifact ?? null;
      if ((current?.hash ?? null) !== input.baseHash) return { status: "conflict", current };
      yield* writeFileAtomic(target.absPath, bytes);
      diagramMetadataCache.delete(target.absPath);
      // A conflict or failed write keeps the upload, so the same save can be retried.
      yield* discardUpload;
      const written = yield* readArtifact(target);
      if (written === null) {
        return yield* new SakubanOperationError({
          message: `Written diagram '${target.relPath}' could not be read back.`,
          code: "io_error",
        });
      }
      return { status: "ok", artifact: written.artifact };
    });
    return yield* withFileLocks([target.absPath], locked);
  });

  const readStatechartFile = (target: Parameters<typeof readArtifact>[0]) =>
    readArtifact(target).pipe(
      Effect.map((read) =>
        read === null
          ? null
          : { artifact: read.artifact, content: new TextDecoder().decode(read.bytes) },
      ),
    );

  const readStatechart: SakubanService["Service"]["readStatechart"] = Effect.fn(
    "SakubanService.readStatechart",
  )(function* (input) {
    const target = yield* resolveProjectSpecPath(input, ["statechart"]);
    const read = yield* readStatechartFile(target);
    if (read === null) {
      return yield* new SakubanOperationError({
        message: `Statechart '${target.relPath}' does not exist.`,
        code: "not_found",
      });
    }
    return read;
  });

  const writeStatechart: SakubanService["Service"]["writeStatechart"] = Effect.fn(
    "SakubanService.writeStatechart",
  )(function* (input) {
    const target = yield* resolveProjectSpecPath(input, ["statechart"]);
    if (Buffer.byteLength(input.content, "utf8") > MAX_STATECHART_BYTES) {
      return yield* new SakubanOperationError({
        message: "Statecharts can be up to 1 MiB.",
        code: "invalid_statechart",
      });
    }
    const parsed = parseStatechartConfig(input.content);
    if (!parsed.ok) {
      return yield* new SakubanOperationError({
        message: parsed.error,
        code: "invalid_statechart",
      });
    }
    const locked = Effect.gen(function* (): Effect.fn.Return<
      SakubanWriteStatechartResult,
      SakubanOperationError
    > {
      const current = yield* readStatechartFile(target);
      if ((current?.artifact.hash ?? null) !== input.baseHash) {
        return {
          status: "conflict",
          current: current?.artifact ?? null,
          currentContent: current?.content ?? null,
        };
      }
      yield* writeFileAtomic(target.absPath, input.content);
      const written = yield* readStatechartFile(target);
      if (written === null) {
        return yield* new SakubanOperationError({
          message: `Written statechart '${target.relPath}' could not be read back.`,
          code: "io_error",
        });
      }
      return { status: "ok", ...written };
    });
    return yield* withFileLocks([target.absPath], locked);
  });

  const deleteArtifact: SakubanService["Service"]["deleteArtifact"] = Effect.fn(
    "SakubanService.deleteArtifact",
  )(function* (input) {
    const target = yield* resolveProjectSpecPath(input, ["diagram", "statechart"]);
    const locked = Effect.gen(function* (): Effect.fn.Return<
      SakubanDeleteArtifactResult,
      SakubanOperationError
    > {
      const current = (yield* readArtifact(target))?.artifact ?? null;
      if (current?.hash !== input.baseHash) return { status: "conflict", current };
      yield* fileSystem.remove(target.absPath).pipe(
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: `Failed to delete ${target.kind} '${target.relPath}'.`,
              code: "io_error",
              cause,
            }),
        ),
      );
      diagramMetadataCache.delete(target.absPath);
      return { status: "ok" };
    });
    return yield* withFileLocks([target.absPath], locked);
  });

  /** A pending attachment is claimed by one message, so each launched thread needs its own copy. */
  const stageDiagramAttachments = Effect.fn("SakubanService.stageDiagramAttachments")(function* (
    workspaceRoot: string,
    specDir: string,
    diagrams: ReadonlyArray<SakubanSpecArtifact>,
    copies: number,
  ) {
    if (Option.isNone(serverConfig) || copies === 0) return [];
    const { attachmentsDir } = serverConfig.value;
    const images: Array<{ readonly name: string; readonly bytes: Uint8Array }> = [];
    const accepted: Array<Pick<ChatAttachment, "type" | "sizeBytes">> = [];
    for (const diagram of diagrams) {
      // Providers reject the whole message over one unreadable or oversized image.
      const read = yield* resolveContainedSpecPath(workspaceRoot, specDir, diagram.path, [
        "diagram",
      ]).pipe(
        Effect.flatMap(readArtifact),
        Effect.orElseSucceed(() => null),
      );
      if (read === null || !isAttachablePng(read.bytes)) continue;
      const { bytes } = read;
      const candidate = { type: "image" as const, sizeBytes: bytes.byteLength };
      if (getProviderAttachmentLimitError([...accepted, candidate]) !== undefined) continue;
      accepted.push(candidate);
      images.push({ name: path.basename(diagram.path).trim(), bytes });
    }
    if (images.length === 0) return [];

    const writeCopy = Effect.fnUntraced(function* (image: (typeof images)[number]) {
      const attachment: ChatAttachment = {
        type: "image",
        id: ChatAttachmentId.make(createPendingAttachmentId()),
        name: image.name,
        mimeType: "image/png",
        sizeBytes: image.bytes.byteLength,
      };
      const filePath = resolveAttachmentPath({ attachmentsDir, attachment });
      if (filePath === null) {
        return yield* new SakubanOperationError({
          message: `Failed to resolve an attachment path for diagram '${image.name}'.`,
          code: "io_error",
        });
      }
      yield* fileSystem.writeFile(filePath, image.bytes);
      return attachment;
    });
    return yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true }).pipe(
      Effect.andThen(
        Effect.forEach(Array.from({ length: copies }), () => Effect.forEach(images, writeCopy)),
      ),
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new SakubanOperationError({
              message: "Failed to stage diagram attachments.",
              code: "io_error",
              cause,
            }),
          ),
      }),
    );
  });

  const compileContext: SakubanService["Service"]["compileContext"] = Effect.fn(
    "SakubanService.compileContext",
  )(function* (input) {
    const snapshot = yield* getWorkspace({ projectId: input.projectId });
    const ws = buildWorkspace([...snapshot.files], undefined, snapshot.artifacts);
    const compiled = compileSakubanContext(ws, input.sectionRef, input.scope, {
      specDir: snapshot.specDir,
    });
    if (compiled === null) {
      return yield* new SakubanOperationError({
        message: `Section '${input.sectionRef}' was not found.`,
        code: "section_not_found",
      });
    }
    const section = getSection(ws, input.sectionRef);
    return {
      targetRef: compiled.targetRef,
      sectionTitle: section?.title ?? compiled.targetRef,
      scope: compiled.scope,
      revision: compiled.revision,
      text: compiled.text,
      chars: compiled.chars,
      parts: compiled.parts,
      includedRefs: compiled.includedRefs,
      coveredRefs: compiled.coveredRefs,
      referencedDiagramPaths: compiled.referencedDiagramPaths,
      referencedStatechartPaths: compiled.referencedStatechartPaths,
    };
  });

  const prepareLaunch: SakubanService["Service"]["prepareLaunch"] = Effect.fn(
    "SakubanService.prepareLaunch",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const snapshot = yield* getWorkspace({ projectId: input.projectId });
    const ws = buildWorkspace([...snapshot.files], undefined, snapshot.artifacts);
    const compiled = compileSakubanContext(ws, input.sectionRef, input.scope, {
      specDir: snapshot.specDir,
    });
    if (compiled === null) {
      return yield* new SakubanOperationError({
        message: `Section '${input.sectionRef}' was not found.`,
        code: "section_not_found",
      });
    }
    if (input.expectedRevision !== undefined && compiled.revision !== input.expectedRevision) {
      return yield* new SakubanOperationError({
        message: "Specification revision changed since context was compiled.",
        code: "revision_mismatch",
      });
    }
    const sectionTitle = getSection(ws, input.sectionRef)?.title ?? compiled.targetRef;

    let baseRef: string | null = null;
    let baseCommit: string | null = null;
    let snapshotRef: string | null = null;

    if (snapshot.hasGit && snapshot.git?.head) {
      if (snapshot.git.dirtySpecFiles.length === 0) {
        baseRef = snapshot.git.branch ?? snapshot.git.head;
        baseCommit = snapshot.git.head;
      } else {
        const created = yield* createSnapshotCommit(
          workspaceRoot,
          snapshot.specDir,
          snapshot.git.head,
        );
        baseRef = created.snapshotRef;
        baseCommit = created.commitSha;
        snapshotRef = created.snapshotRef;
      }
    }

    const referencedDiagrams = new Set(compiled.referencedDiagramPaths);
    const attachmentSets = yield* stageDiagramAttachments(
      workspaceRoot,
      snapshot.specDir,
      (snapshot.artifacts ?? []).filter((artifact) => referencedDiagrams.has(artifact.path)),
      Math.min(input.attachmentCopies ?? 1, MAX_ATTACHMENT_COPIES),
    );

    return {
      baseRef,
      baseCommit,
      snapshotRef,
      revision: compiled.revision,
      sectionRef: compiled.targetRef,
      sectionTitle,
      scope: compiled.scope,
      promptText: compiled.text,
      chars: compiled.chars,
      coveredRefs: compiled.coveredRefs,
      attachmentSets,
      referencedDiagramPaths: compiled.referencedDiagramPaths,
    };
  });

  const getThreadProposals: SakubanService["Service"]["getThreadProposals"] = Effect.fn(
    "SakubanService.getThreadProposals",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const thread = yield* threads.getThreadShell(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: `Failed to load thread ${input.threadId}.`,
            code: "thread_lookup_failed",
            cause,
          }),
      ),
    );
    if (thread === null || thread.projectId !== input.projectId) {
      return yield* new SakubanOperationError({
        message: `Thread ${input.threadId} was not found in project ${input.projectId}.`,
        code: "thread_not_found",
      });
    }

    const worktreeExists =
      thread.worktreePath !== null &&
      (yield* fileSystem.exists(thread.worktreePath).pipe(Effect.orElseSucceed(() => false)));
    if (!worktreeExists) {
      const resolvedBranch =
        thread.branch === null
          ? null
          : yield* runGit(workspaceRoot, [
              "rev-parse",
              "--verify",
              "--quiet",
              `${thread.branch}^{commit}`,
            ]).pipe(Effect.orElseSucceed(() => null));
      // Without a checkout to read, every chapter would look deleted, and accepting that would
      // erase the spec.
      if (resolvedBranch?.code !== 0) return { threadId: input.threadId, specDir, files: [] };
    }

    const baseCommit = thread.specOrigin?.baseCommit ?? null;
    // Unread is not deleted: reporting these would let a review erase them.
    const unreadPaths = new Set<string>();
    const baseMap = new Map<string, string>();
    if (baseCommit !== null) {
      const base = yield* readGitSpecMap(workspaceRoot, specDir, baseCommit);
      for (const skipped of base.skippedPaths) unreadPaths.add(skipped);
      for (const [filePath, content] of base.files) baseMap.set(filePath, content);
    }

    const proposedMap = new Map<string, string>();
    if (worktreeExists && thread.worktreePath !== null) {
      if (yield* specDirEscapes(thread.worktreePath, specDir)) {
        return { threadId: input.threadId, specDir, files: [] };
      }
      const worktree = yield* collectTextFiles(thread.worktreePath, specDir, [
        "chapter",
        "statechart",
      ]);
      for (const oversized of worktree.oversizedPaths) unreadPaths.add(oversized);
      for (const file of worktree.files) proposedMap.set(file.path, file.content);
    } else if (thread.branch !== null) {
      const branch = yield* readGitSpecMap(workspaceRoot, specDir, thread.branch);
      for (const skipped of branch.skippedPaths) unreadPaths.add(skipped);
      for (const [filePath, content] of branch.files) proposedMap.set(filePath, content);
    }

    const current = yield* collectTextFiles(workspaceRoot, specDir, ["chapter", "statechart"]);
    for (const oversized of current.oversizedPaths) unreadPaths.add(oversized);
    const currentMap = new Map(current.files.map((file) => [file.path, file.content]));

    const allPaths = [...new Set([...baseMap.keys(), ...proposedMap.keys()])].sort(comparePaths);
    const files: Array<SakubanProposalFile> = [];
    for (const filePath of allPaths) {
      if (unreadPaths.has(filePath)) continue;
      const baseContent = baseMap.get(filePath) ?? null;
      const proposedContent = proposedMap.get(filePath) ?? null;
      if (baseContent === proposedContent) continue;
      files.push({
        path: filePath,
        baseContent,
        proposedContent,
        currentContent: currentMap.get(filePath) ?? null,
      });
    }

    return {
      threadId: input.threadId,
      specDir,
      files,
    };
  });

  const getThreadSpecDiff: SakubanService["Service"]["getThreadSpecDiff"] = Effect.fn(
    "SakubanService.getThreadSpecDiff",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const thread = yield* threads.getThreadShell(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new SakubanOperationError({
            message: `Failed to load thread ${input.threadId}.`,
            code: "thread_lookup_failed",
            cause,
          }),
      ),
    );
    if (thread === null || thread.projectId !== input.projectId) {
      return yield* new SakubanOperationError({
        message: `Thread ${input.threadId} was not found in project ${input.projectId}.`,
        code: "thread_not_found",
      });
    }

    const origin = thread.specOrigin;
    if (!origin) {
      return {
        threadId: input.threadId,
        sectionRef: "",
        scope: "slice",
        baselineAvailable: false,
        targetMissing: false,
        changes: [],
      };
    }

    const currentSnapshot = yield* getWorkspace({ projectId: input.projectId });
    const currentWs = buildWorkspace(
      [...currentSnapshot.files],
      undefined,
      currentSnapshot.artifacts,
    );

    const baseCommit = origin.baseCommit ?? null;
    if (baseCommit !== null) {
      const verified = yield* runGit(workspaceRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${baseCommit}^{commit}`,
      ]).pipe(Effect.orElseSucceed(() => null));
      if (verified !== null && verified.code === 0) {
        const base = yield* readGitSpecEntries(workspaceRoot, specDir, baseCommit);
        const baseWs = buildWorkspace(base.files, undefined, base.artifacts);
        const baseCompiled = compileSakubanContext(baseWs, origin.sectionRef, origin.scope, {
          specDir,
        });
        if (baseCompiled !== null && baseCompiled.revision === origin.revision) {
          const diff = diffCompiledContexts(baseWs, currentWs, origin.sectionRef, origin.scope);
          return {
            threadId: input.threadId,
            sectionRef: diff.resolvedSectionRef ?? origin.sectionRef,
            scope: origin.scope,
            baselineAvailable: true,
            targetMissing: diff.targetMissing,
            changes: [...diff.changes],
          };
        }
      }
    }

    const records = yield* threads
      .getThreadRecords(input.threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.orElseSucceed(() => null));
    const earliestUserMessage = records?.messages.reduce<(typeof records.messages)[number] | null>(
      (earliest, candidate) =>
        earliest === null || candidate.createdAt < earliest.createdAt ? candidate : earliest,
      null,
    );
    const firstUserText = earliestUserMessage?.text ?? null;
    const parsed = firstUserText ? parseCompiledContextPrompt(firstUserText) : null;
    if (parsed !== null && parsed.revision === origin.revision) {
      const diff = diffCompiledContextBlocks(
        parsed.blocks,
        currentWs,
        origin.sectionRef,
        origin.scope,
      );
      return {
        threadId: input.threadId,
        sectionRef: diff.resolvedSectionRef ?? origin.sectionRef,
        scope: origin.scope,
        baselineAvailable: true,
        targetMissing: diff.targetMissing,
        changes: [...diff.changes],
      };
    }

    return {
      threadId: input.threadId,
      sectionRef: origin.sectionRef,
      scope: origin.scope,
      baselineAvailable: false,
      targetMissing:
        (getSection(currentWs, origin.sectionRef) ??
          resolveStoredRef(currentWs, origin.sectionRef)) === null,
      changes: [],
    };
  });

  const getThreadTelemetry: SakubanService["Service"]["getThreadTelemetry"] = Effect.fn(
    "SakubanService.getThreadTelemetry",
  )(function* (input) {
    const uniqueThreadIds = [...new Set(input.threadIds)];
    if (uniqueThreadIds.length === 0) {
      return { entries: [] };
    }

    const agentUsage = Option.isSome(hostResources)
      ? yield* hostResources.value.readAgentUsage.pipe(Effect.orElseSucceed(() => []))
      : [];
    const usageByThreadId = new Map<string, { memoryBytes: number; cpuCores: number | null }>();
    for (const entry of agentUsage) {
      if (entry.threadId === null) continue;
      const prev = usageByThreadId.get(entry.threadId);
      if (prev === undefined) {
        usageByThreadId.set(entry.threadId, {
          memoryBytes: entry.memoryBytes,
          cpuCores: entry.cpuCores,
        });
      } else {
        prev.memoryBytes += entry.memoryBytes;
        if (entry.cpuCores !== null) {
          prev.cpuCores = (prev.cpuCores ?? 0) + entry.cpuCores;
        }
      }
    }

    const entries: Array<SakubanThreadRunTelemetry> = [];
    for (const threadId of uniqueThreadIds) {
      const shell = yield* threads.getThreadShell(threadId).pipe(
        Effect.mapError(
          (cause) =>
            new SakubanOperationError({
              message: `Failed to load thread ${threadId}.`,
              code: "thread_lookup_failed",
              cause,
            }),
        ),
      );
      if (shell === null || shell.projectId !== input.projectId) {
        continue;
      }

      const resource = usageByThreadId.get(threadId) ?? null;
      const latestRunId = shell.latestRunId;
      if (latestRunId === null) {
        entries.push({
          threadId,
          runId: null,
          startedAt: shell.latestRunStartedAt ? DateTime.formatIso(shell.latestRunStartedAt) : null,
          completedAt: shell.latestRunCompletedAt
            ? DateTime.formatIso(shell.latestRunCompletedAt)
            : null,
          usageStatus: null,
          inputTokens: null,
          outputTokens: null,
          cachedInputTokens: null,
          reasoningTokens: null,
          cpuCores: resource?.cpuCores ?? null,
          memoryBytes: resource === null ? null : Math.max(0, Math.round(resource.memoryBytes)),
          latestAssistantPreview: null,
        });
        continue;
      }

      const runRecords = yield* threads
        .getThreadRecords(threadId, ["runs", "attempts"], {
          runIds: [latestRunId],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SakubanOperationError({
                message: `Failed to load telemetry records for thread ${threadId}.`,
                code: "thread_lookup_failed",
                cause,
              }),
          ),
        );

      const latestRun =
        runRecords.runs.find((run) => run.id === latestRunId) ?? runRecords.runs.at(-1) ?? null;
      const attemptIds = runRecords.attempts
        .filter((attempt) => attempt.runId === latestRunId)
        .map((attempt) => attempt.id);
      const attemptIdSet = new Set(attemptIds);

      const { providerTurns, messages } =
        attemptIds.length > 0
          ? yield* threads
              .getThreadRecords(threadId, ["providerTurns", "messages"], {
                providerTurnAttemptIds: attemptIds,
                messageRoles: ["assistant"],
                messageRunIds: [latestRunId],
                recentMessageLimit: 5,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SakubanOperationError({
                      message: `Failed to load telemetry records for thread ${threadId}.`,
                      code: "thread_lookup_failed",
                      cause,
                    }),
                ),
              )
          : {
              providerTurns: [],
              messages: (yield* threads
                .getThreadRecords(threadId, ["messages"], {
                  messageRoles: ["assistant"],
                  messageRunIds: [latestRunId],
                  recentMessageLimit: 5,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new SakubanOperationError({
                        message: `Failed to load telemetry records for thread ${threadId}.`,
                        code: "thread_lookup_failed",
                        cause,
                      }),
                  ),
                )).messages,
            };

      const runTurns = providerTurns.filter(
        (turn) => turn.runAttemptId !== null && attemptIdSet.has(turn.runAttemptId),
      );

      let sawUsable = false;
      let sawPartial = false;
      let sawUnavailable = false;
      let inputTokensSum = 0;
      let outputTokensSum = 0;
      let cachedInputTokensSum = 0;
      let sawCached = false;
      let reasoningTokensSum = 0;
      let sawReasoning = false;

      for (const turn of runTurns) {
        const usage = turn.turnTokenUsage;
        if (usage === undefined) continue;
        if (usage.usageStatus === "unavailable") {
          sawUnavailable = true;
          continue;
        }
        const hasCounts = usage.inputTokens !== undefined || usage.outputTokens !== undefined;
        if (!hasCounts) {
          sawUnavailable = true;
          continue;
        }
        sawUsable = true;
        if (usage.usageStatus === "partial") {
          sawPartial = true;
        }
        inputTokensSum += usage.inputTokens ?? 0;
        outputTokensSum += usage.outputTokens ?? 0;
        if (usage.cachedInputTokens !== undefined) {
          cachedInputTokensSum += usage.cachedInputTokens;
          sawCached = true;
        }
        if (usage.reasoningTokens !== undefined) {
          reasoningTokensSum += usage.reasoningTokens;
          sawReasoning = true;
        }
      }

      const usageStatus: SakubanThreadRunTelemetry["usageStatus"] = sawUsable
        ? sawPartial || sawUnavailable
          ? "partial"
          : "complete"
        : sawUnavailable
          ? "unavailable"
          : null;

      let latestAssistantPreview: string | null = null;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const message = messages[i];
        if (message?.role !== "assistant" || message.runId !== latestRunId) continue;
        const normalized = message.text.replace(/\s+/g, " ").trim();
        if (!normalized) continue;
        latestAssistantPreview =
          normalized.length > 400 ? `${normalized.slice(0, 399)}…` : normalized;
        break;
      }

      const startedAtDate = latestRun?.startedAt ?? shell.latestRunStartedAt ?? null;
      const completedAtDate = latestRun?.completedAt ?? shell.latestRunCompletedAt ?? null;

      entries.push({
        threadId,
        runId: latestRun?.id ?? latestRunId,
        startedAt: startedAtDate === null ? null : DateTime.formatIso(startedAtDate),
        completedAt: completedAtDate === null ? null : DateTime.formatIso(completedAtDate),
        usageStatus,
        inputTokens: sawUsable ? inputTokensSum : null,
        outputTokens: sawUsable ? outputTokensSum : null,
        cachedInputTokens: sawUsable && sawCached ? cachedInputTokensSum : null,
        reasoningTokens: sawUsable && sawReasoning ? reasoningTokensSum : null,
        cpuCores: resource?.cpuCores ?? null,
        memoryBytes: resource === null ? null : Math.max(0, Math.round(resource.memoryBytes)),
        latestAssistantPreview,
      });
    }

    return { entries };
  });

  const getSectionHistory: SakubanService["Service"]["getSectionHistory"] = Effect.fn(
    "SakubanService.getSectionHistory",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const { chapterKey, sectionId } = splitRef(input.sectionRef);
    if (!sectionId) {
      return yield* new SakubanOperationError({
        message: `Invalid section ref '${input.sectionRef}'.`,
        code: "invalid_ref",
      });
    }
    const { relPath, absPath } = yield* resolveContainedSpecPath(
      workspaceRoot,
      specDir,
      `${chapterKey}.md`,
    );
    const repoRelPath = `${specDir}/${relPath}`;

    const versions: Array<SakubanSectionVersion> = [];
    const gitInfo = yield* inspectGitState(workspaceRoot, specDir);

    if (gitInfo.hasGit && gitInfo.git?.head) {
      const logOut = yield* runGit(workspaceRoot, [
        "log",
        `--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s`,
        "-n",
        String(HISTORY_LIMIT),
        "--",
        repoRelPath,
      ]).pipe(Effect.orElseSucceed(() => null));

      if (logOut !== null && logOut.code === 0) {
        let lastSource: string | null = null;
        for (const line of logOut.stdout.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const [sha, shortSha, author, date, subject] = line.split("\x1f");
          if (!sha || !shortSha) continue;
          const shown = yield* runGit(workspaceRoot, ["show", `${sha}:${repoRelPath}`]).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (shown === null || shown.code !== 0) continue;
          const chapter = parseChapter({ path: relPath, content: shown.stdout });
          const section = sectionInChapter(chapter, sectionId);
          if (section === null) continue;
          const source = sectionSource(chapter, section);
          if (source === lastSource) continue;
          lastSource = source;
          const commit: SakubanCommit = {
            sha,
            shortSha,
            author: author ?? "",
            date: date ?? "",
            subject: subject ?? "",
          };
          versions.push({ commit, title: section.title, source });
        }
      }
    }

    const workingFile = yield* readSpecFile(absPath, relPath);
    if (workingFile !== null) {
      const chapter = parseChapter(workingFile);
      const section = sectionInChapter(chapter, sectionId);
      if (section !== null) {
        const source = sectionSource(chapter, section);
        if (versions.length === 0 || versions[0]?.source !== source) {
          versions.unshift({ commit: null, title: section.title, source });
        }
      }
    }

    return { versions };
  });

  const checkpoint: SakubanService["Service"]["checkpoint"] = Effect.fn(
    "SakubanService.checkpoint",
  )(function* (input) {
    const workspaceRoot = yield* resolveProjectRoot(input.projectId);
    const specDir = yield* readSpecDir(workspaceRoot);
    const gitInfo = yield* inspectGitState(workspaceRoot, specDir);
    if (!gitInfo.hasGit) {
      return yield* new SakubanOperationError({
        message: "Cannot checkpoint spec: workspace is not a git repository.",
        code: "not_a_git_repo",
      });
    }
    const addOut = yield* runGit(workspaceRoot, ["add", "-A", "--", specDir]);
    if (addOut.code !== 0) {
      return yield* new SakubanOperationError({
        message: "Failed to stage spec directory.",
        code: "git_error",
      });
    }
    const commitOut = yield* runGit(workspaceRoot, ["commit", "-m", input.message, "--", specDir]);
    if (commitOut.code !== 0) {
      return yield* new SakubanOperationError({
        message: "Failed to commit spec checkpoint.",
        code: "git_error",
      });
    }
    const [shaOut, subjectOut] = yield* Effect.all([
      runGit(workspaceRoot, ["rev-parse", "HEAD"]),
      runGit(workspaceRoot, ["log", "-1", "--format=%s", "HEAD"]),
    ]);
    const sha = shaOut.stdout.trim();
    if (shaOut.code !== 0 || !sha) {
      return yield* new SakubanOperationError({
        message: "Failed to read checkpoint commit hash.",
        code: "git_error",
      });
    }
    return {
      sha,
      subject: subjectOut.code === 0 ? subjectOut.stdout.trim() : input.message,
    };
  });

  return SakubanService.of({
    getWorkspace,
    writeChapter,
    deleteChapter,
    renameChapter,
    writeDiagram,
    readStatechart,
    writeStatechart,
    deleteArtifact,
    compileContext,
    prepareLaunch,
    getThreadProposals,
    getThreadSpecDiff,
    getThreadTelemetry,
    getSectionHistory,
    checkpoint,
  });
});

export const layer = Layer.effect(SakubanService, make);
