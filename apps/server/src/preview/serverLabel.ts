const MAX_LABEL_LENGTH = 48;

const GENERIC_RUNTIMES: ReadonlySet<string> = new Set([
  "node",
  "nodejs",
  "bun",
  "deno",
  "python",
  "python3",
  "py",
  "ruby",
  "php",
  "java",
  "go",
  "dotnet",
  "elixir",
  "erl",
  "beam.smp",
  "perl",
  "sh",
  "bash",
  "zsh",
  "fish",
  "env",
  "npx",
  "pnpx",
  "pnpm",
  "npm",
  "yarn",
  "vp",
  "tsx",
  "ts-node",
  "nodemon",
  "jiti",
  "uv",
  "poetry",
  "pipenv",
  "bundle",
  "cargo",
  "air",
]);

const WRAPPER_EXECUTABLES: ReadonlySet<string> = new Set([
  "env",
  "npx",
  "pnpx",
  "pnpm",
  "npm",
  "yarn",
  "vp",
  "tsx",
  "ts-node",
  "nodemon",
  "jiti",
  "uv",
  "poetry",
  "pipenv",
  "bundle",
]);

const WRAPPER_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "run",
  "exec",
  "watch",
  "dlx",
  "x",
  "start",
  "dev",
  "serve",
]);

const RUNTIME_FLAGS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "--conditions",
  "-C",
  "--env-file",
  "--env-file-if-exists",
  "--inspect",
  "--inspect-brk",
  "--inspect-port",
  "--max-old-space-size",
  "-e",
  "--eval",
  "-p",
  "--print",
  "-c",
  "-I",
  "-cp",
  "-classpath",
  "--class-path",
  "--config",
  "--filter",
  "--cwd",
  "--dir",
]);

const KNOWN_DEV_TOOLS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:^|[/\\])vite(?:\.(?:m?js|cjs|ts))?$/i, "Vite"],
  [/(?:^|[/\\])next(?:-server)?(?:\.(?:m?js|cjs|ts)|\s|$)/i, "Next.js"],
  [/(?:^|[/\\])astro(?:\.(?:m?js|cjs|ts))?$/i, "Astro"],
  [/(?:^|[/\\])(?:nuxt|nuxi)(?:\.(?:m?js|cjs|ts))?$/i, "Nuxt"],
  [/(?:^|[/\\])react-router(?:\.(?:m?js|cjs|ts))?$/i, "React Router"],
  [/(?:^|[/\\])remix(?:\.(?:m?js|cjs|ts))?$/i, "Remix"],
  [/(?:^|[/\\])storybook(?:\.(?:m?js|cjs|ts))?$/i, "Storybook"],
  [/(?:^|[/\\])webpack(?:-dev-server)?(?:\.(?:m?js|cjs|ts))?$/i, "Webpack"],
  [/(?:^|[/\\])rsbuild(?:\.(?:m?js|cjs|ts))?$/i, "Rsbuild"],
  [/(?:^|[/\\])rspack(?:\.(?:m?js|cjs|ts))?$/i, "Rspack"],
  [/(?:^|[/\\])parcel(?:\.(?:m?js|cjs|ts))?$/i, "Parcel"],
  [/(?:^|[/\\])esbuild(?:\.(?:m?js|cjs|ts))?$/i, "esbuild"],
  [/(?:^|[/\\])metro(?:\.(?:m?js|cjs|ts))?$/i, "Metro"],
  [/(?:^|[/\\])expo(?:\.(?:m?js|cjs|ts))?$/i, "Expo"],
  [/(?:^|[/\\])wrangler(?:\.(?:m?js|cjs|ts))?$/i, "Wrangler"],
  [/(?:^|[/\\])(?:nitro|nitropack)(?:\.(?:m?js|cjs|ts))?$/i, "Nitro"],
  [/(?:^|[/\\])svelte-?kit(?:\.(?:m?js|cjs|ts))?$/i, "SvelteKit"],
  [/(?:^|[/\\])docusaurus(?:\.(?:m?js|cjs|ts))?$/i, "Docusaurus"],
  [/(?:^|[/\\])vitepress(?:\.(?:m?js|cjs|ts))?$/i, "VitePress"],
  [/(?:^|[/\\])nest(?:\.(?:m?js|cjs|ts))?$/i, "NestJS"],
  [/(?:^|[/\\])convex(?:\.(?:m?js|cjs|ts))?$/i, "Convex"],
  [/(?:^|[/\\])vitest(?:\.(?:m?js|cjs|ts))?$/i, "Vitest"],
  [/(?:^|[/\\])playwright(?:\.(?:m?js|cjs|ts))?$/i, "Playwright"],
  [/(?:^|[/\\])uvicorn$/i, "uvicorn"],
  [/(?:^|[/\\])gunicorn$/i, "Gunicorn"],
  [/(?:^|[/\\])fastapi$/i, "FastAPI"],
  [/(?:^|[/\\])flask$/i, "Flask"],
  [/(?:^|[/\\])streamlit$/i, "Streamlit"],
  [/(?:^|[/\\])gradio$/i, "Gradio"],
  [/(?:^|[/\\])jupyter(?:-lab|-notebook)?$/i, "Jupyter"],
  [/(?:^|[/\\])rails$/i, "Rails"],
  [/(?:^|[/\\])puma$/i, "Puma"],
  [/(?:^|[/\\])jekyll$/i, "Jekyll"],
  [/(?:^|[/\\])artisan$/i, "Laravel"],
  [/(?:^|[/\\])hugo$/i, "Hugo"],
];

const KNOWN_NODE_MODULE_TOOLS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[/\\]node_modules[/\\](?:@voidzero-dev[/\\]vite-plus-core|vite)[/\\]/i, "Vite"],
  [/[/\\]node_modules[/\\]next[/\\]/i, "Next.js"],
  [/[/\\]node_modules[/\\]astro[/\\]/i, "Astro"],
  [/[/\\]node_modules[/\\](?:nuxt|nuxi)[/\\]/i, "Nuxt"],
  [/[/\\]node_modules[/\\]@?react-router[/\\]/i, "React Router"],
  [/[/\\]node_modules[/\\]@remix-run[/\\]/i, "Remix"],
  [/[/\\]node_modules[/\\]@?storybook[/\\]/i, "Storybook"],
  [/[/\\]node_modules[/\\]webpack(?:-dev-server)?[/\\]/i, "Webpack"],
  [/[/\\]node_modules[/\\]@expo[/\\]cli[/\\]/i, "Expo"],
  [/[/\\]node_modules[/\\]metro[/\\]/i, "Metro"],
  [/[/\\]node_modules[/\\]wrangler[/\\]/i, "Wrangler"],
  [/[/\\]node_modules[/\\]@sveltejs[/\\]kit[/\\]/i, "SvelteKit"],
  [/[/\\]node_modules[/\\]@angular[/\\]cli[/\\]/i, "Angular"],
  [/[/\\]node_modules[/\\]@docusaurus[/\\]/i, "Docusaurus"],
  [/[/\\]node_modules[/\\]vitepress[/\\]/i, "VitePress"],
  [/[/\\]node_modules[/\\]@nestjs[/\\]cli[/\\]/i, "NestJS"],
  [/[/\\]node_modules[/\\]vitest[/\\]/i, "Vitest"],
  [/[/\\]node_modules[/\\]playwright[/\\]/i, "Playwright"],
];

const DEDICATED_BINARIES: Readonly<Record<string, string>> = {
  postgres: "Postgres",
  postgresql: "Postgres",
  postmaster: "Postgres",
  "redis-server": "Redis",
  "valkey-server": "Valkey",
  mongod: "MongoDB",
  mysqld: "MySQL",
  mariadbd: "MariaDB",
  caddy: "Caddy",
  nginx: "nginx",
  minio: "MinIO",
  mailpit: "Mailpit",
  ollama: "Ollama",
  hugo: "Hugo",
  "cloud-sql-proxy": "Cloud SQL Proxy",
};

const GENERIC_SCRIPT_STEMS: ReadonlySet<string> = new Set([
  "index",
  "main",
  "bin",
  "server",
  "app",
  "cli",
  "dev",
  "start",
  "entry",
  "run",
  "boot",
  "www",
]);

const GENERIC_DIR_NAMES: ReadonlySet<string> = new Set([
  "",
  ".",
  "..",
  "src",
  "dist",
  "build",
  "bin",
  "scripts",
  "public",
  "tmp",
  "temp",
  "var",
  "usr",
  "opt",
  "home",
  "users",
]);

const OPAQUE_WORKTREE_DIR =
  /^(?:t3-[0-9a-f-]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

export interface ServerLabelInput {
  readonly processName: string | null;
  readonly argv?: ReadonlyArray<string> | undefined;
  readonly commandLine?: string | undefined;
  readonly cwd?: string | null | undefined;
  readonly packageName?: string | null | undefined;
  readonly homeDir?: string | null | undefined;
}

function splitCommandLine(commandLine: string): ReadonlyArray<string> {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine.charAt(i);
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function pathBasename(value: string): string {
  const trimmed = value.replace(/[/\\]+$/u, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function normalizeExecutableName(token: string): string {
  return pathBasename(token)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|com|mjs|cjs|js)$/i, "")
    .replace(/^(python3?)\.\d+$/i, "$1")
    .replace(/^(ruby|php|perl)\d+(?:\.\d+)*$/i, "$1");
}

function sanitizeLabel(raw: string): string | null {
  const cleaned = raw
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > MAX_LABEL_LENGTH ? `${cleaned.slice(0, MAX_LABEL_LENGTH - 1)}…` : cleaned;
}

function contextNameFromInput(
  packageName: string | null | undefined,
  cwd: string | null | undefined,
  homeDir: string | null | undefined,
): string | null {
  if (packageName) {
    const trimmed = packageName.trim();
    const unscoped = trimmed.startsWith("@")
      ? trimmed.slice(trimmed.indexOf("/") + 1) || trimmed
      : trimmed;
    if (unscoped.length > 0 && !OPAQUE_WORKTREE_DIR.test(unscoped)) {
      return unscoped;
    }
  }
  if (!cwd) return null;
  const normalizedCwd = cwd.trim().replace(/[/\\]+$/u, "");
  const normalizedHome = homeDir?.trim().replace(/[/\\]+$/u, "") ?? null;
  if (normalizedCwd.length === 0 || (normalizedHome !== null && normalizedCwd === normalizedHome)) {
    return null;
  }
  const segments = normalizedCwd.split(/[/\\]+/).filter((segment) => segment.length > 0);
  // Step past generic subdirectories like `src` or `dist`, stopping before opaque worktree hashes.
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]!;
    if (/^[a-z]:$/i.test(segment)) return null;
    if (OPAQUE_WORKTREE_DIR.test(segment)) return null;
    if (GENERIC_DIR_NAMES.has(segment.toLowerCase())) continue;
    return segment;
  }
  return null;
}

function matchKnownTool(token: string, remaining: ReadonlyArray<string>): string | null {
  for (const [pattern, name] of KNOWN_NODE_MODULE_TOOLS) {
    if (pattern.test(token)) return name;
  }
  for (const [pattern, name] of KNOWN_DEV_TOOLS) {
    if (pattern.test(token)) return name;
  }
  const base = pathBasename(token).toLowerCase();
  if (base === "manage.py" && remaining.some((arg) => arg === "runserver")) return "Django";
  if (base === "prisma" && remaining.some((arg) => arg === "studio")) return "Prisma Studio";
  if (base === "drizzle-kit" && remaining.some((arg) => arg === "studio")) return "Drizzle Studio";
  if (base === "ng" && remaining.some((arg) => arg === "serve")) return "Angular";
  return null;
}

function matchPythonModule(moduleName: string): string {
  const lowered = moduleName.toLowerCase();
  if (lowered === "http.server") return "http.server";
  if (lowered === "uvicorn") return "uvicorn";
  if (lowered === "gunicorn") return "Gunicorn";
  if (lowered === "fastapi") return "FastAPI";
  if (lowered === "flask") return "Flask";
  if (lowered === "streamlit") return "Streamlit";
  if (lowered === "jupyter" || lowered === "jupyterlab") return "Jupyter";
  return moduleName.split(".")[0] || moduleName;
}

function scriptStem(token: string): string | null {
  const base = pathBasename(token);
  if (base.length === 0 || base.startsWith("-")) return null;
  const stem = base.replace(/\.(?:m?js|cjs|m?ts|cts|tsx|jsx|py|rb|php|go|jar)$/i, "");
  if (stem.length === 0 || stem === "." || stem === "..") return null;
  return stem;
}

function parseTargetFromArgv(argv: ReadonlyArray<string>): {
  readonly tool: string | null;
  readonly script: string | null;
  readonly dedicatedBinary: string | null;
  readonly isGenericRuntime: boolean;
} {
  if (argv.length === 0) {
    return { tool: null, script: null, dedicatedBinary: null, isGenericRuntime: false };
  }
  const execName = normalizeExecutableName(argv[0]!);
  const dedicated = DEDICATED_BINARIES[execName] ?? null;
  if (dedicated !== null) {
    return { tool: null, script: null, dedicatedBinary: dedicated, isGenericRuntime: false };
  }
  const execTool = matchKnownTool(argv[0]!, argv.slice(1));
  if (execTool !== null) {
    return { tool: execTool, script: null, dedicatedBinary: null, isGenericRuntime: false };
  }
  if (!GENERIC_RUNTIMES.has(execName)) {
    return { tool: null, script: null, dedicatedBinary: null, isGenericRuntime: false };
  }

  let index = 1;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === "--") {
      index += 1;
      continue;
    }
    if (execName.startsWith("python") && token === "-m" && index + 1 < argv.length) {
      return {
        tool: matchPythonModule(argv[index + 1]!),
        script: null,
        dedicatedBinary: null,
        isGenericRuntime: true,
      };
    }
    if (execName === "java" && token === "-jar" && index + 1 < argv.length) {
      return {
        tool: null,
        script: scriptStem(argv[index + 1]!),
        dedicatedBinary: null,
        isGenericRuntime: true,
      };
    }
    if (execName === "php" && token === "-S") {
      return { tool: "PHP", script: null, dedicatedBinary: null, isGenericRuntime: true };
    }
    if (token.startsWith("-")) {
      index += RUNTIME_FLAGS_WITH_VALUE.has(token) && !token.includes("=") ? 2 : 1;
      continue;
    }
    // Skip `KEY=value` prefixes under `env`.
    if (execName === "env" && token.includes("=")) {
      index += 1;
      continue;
    }

    const tool = matchKnownTool(token, argv.slice(index + 1));
    if (tool !== null) {
      return { tool, script: null, dedicatedBinary: null, isGenericRuntime: true };
    }

    const tokenName = normalizeExecutableName(token);
    if (WRAPPER_EXECUTABLES.has(tokenName) || WRAPPER_SUBCOMMANDS.has(token.toLowerCase())) {
      index += 1;
      continue;
    }

    return { tool: null, script: scriptStem(token), dedicatedBinary: null, isGenericRuntime: true };
  }

  return { tool: null, script: null, dedicatedBinary: null, isGenericRuntime: true };
}

/**
 * Infers a concise, secret-free human label for a local listening server from its process command
 * and working directory (for example `web (Vite)`, `server`, or `Postgres`).
 */
export function inferServerLabel(input: ServerLabelInput): string | null {
  const argv =
    input.argv && input.argv.length > 0
      ? input.argv
      : input.commandLine
        ? splitCommandLine(input.commandLine)
        : [];
  const { tool, script, dedicatedBinary, isGenericRuntime } = parseTargetFromArgv(argv);

  if (dedicatedBinary !== null) {
    return sanitizeLabel(dedicatedBinary);
  }

  if (argv.length === 0 && input.processName) {
    const dedicatedFromName = DEDICATED_BINARIES[normalizeExecutableName(input.processName)];
    if (dedicatedFromName) return sanitizeLabel(dedicatedFromName);
  }

  const context = contextNameFromInput(input.packageName, input.cwd, input.homeDir);

  if (tool !== null) {
    if (context !== null && context.toLowerCase() !== tool.toLowerCase()) {
      return sanitizeLabel(`${context} (${tool})`);
    }
    return sanitizeLabel(tool);
  }

  // Only attach cwd/script labels for generic runtimes; dedicated binaries keep their processName.
  if (!isGenericRuntime) {
    return null;
  }

  const specificScript =
    script !== null && !GENERIC_SCRIPT_STEMS.has(script.toLowerCase()) ? script : null;

  if (context !== null && specificScript !== null) {
    if (context.toLowerCase() === specificScript.toLowerCase()) {
      return sanitizeLabel(context);
    }
    return sanitizeLabel(`${context} (${specificScript})`);
  }

  if (context !== null) return sanitizeLabel(context);
  if (specificScript !== null) return sanitizeLabel(specificScript);
  return null;
}
