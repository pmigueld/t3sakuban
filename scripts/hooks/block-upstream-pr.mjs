#!/usr/bin/env node
/**
 * Blocks agents from opening PRs on or pushing to upstream (`pingdotgg/t3code`).
 * Supports Antigravity, Claude Code, Codex, and Cursor/Grok Build hook formats.
 */

import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const BLOCKED_REPO = "pingdotgg/t3code";

export const BLOCK_REASON =
  `Blocked by repo hook: agents are strictly forbidden from opening pull requests on or pushing to ${BLOCKED_REPO}. ` +
  `Upstream PRs must be opened manually by the user outside an agent. ` +
  `Target the fork (pmigueld/t3sakuban) instead, and ensure 'git config remote.origin.gh-resolved base' is set.`;

/**
 * Normalize a GitHub repo slug or git remote URL to lowercase `owner/repo`.
 * Returns null if the value cannot be recognized as a repo slug/URL.
 */
export function normalizeRepo(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;

  // Strip surrounding quotes if present.
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }

  // Handle full URLs: https://github.com/owner/repo(.git), ssh://git@github.com/owner/repo(.git)
  const urlMatch = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?[^/\s]+\/([^/\s]+\/[^/\s#?]+)/i.exec(
    value,
  );
  if (urlMatch?.[1]) {
    return urlMatch[1]
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  // Handle SCP-like SSH URLs: git@github.com:owner/repo(.git)
  const scpMatch = /^(?:[^@:\s]+@)?[^:\s]+:([^/\s]+\/[^/\s#?]+)/i.exec(value);
  if (scpMatch?.[1] && !value.includes("://")) {
    return scpMatch[1]
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  // Handle host-prefixed slugs: github.com/owner/repo
  const hostSlugMatch = /^(?:www\.)?github\.com\/([^/\s]+\/[^/\s#?]+)/i.exec(value);
  if (hostSlugMatch?.[1]) {
    return hostSlugMatch[1]
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  // Handle plain owner/repo slugs.
  const slugMatch = /^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?$/i.exec(value);
  if (slugMatch?.[1]) {
    return slugMatch[1].toLowerCase();
  }

  return null;
}

export function isBlockedRepo(raw) {
  return normalizeRepo(raw) === BLOCKED_REPO;
}

/**
 * Parse `git config --get-regexp '^remote\..*\.(url|pushurl|gh-resolved)$'` output.
 */
export function parseRemoteConfig(output) {
  const urls = new Map();
  const pushUrls = new Map();
  const ghResolved = new Map();

  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const spaceIdx = line.search(/\s/);
    if (spaceIdx <= 0) continue;
    const key = line.slice(0, spaceIdx);
    const val = line.slice(spaceIdx + 1).trim();
    if (!val) continue;

    const match = /^remote\.(.+)\.(url|pushurl|gh-resolved)$/u.exec(key);
    if (!match) continue;
    const [, remoteName, field] = match;
    if (field === "url") urls.set(remoteName, val);
    else if (field === "pushurl") pushUrls.set(remoteName, val);
    else if (field === "gh-resolved") ghResolved.set(remoteName, val);
  }

  return { urls, pushUrls, ghResolved };
}

/**
 * Resolve the default PR repository mirroring T3 Code's RepositoryIdentityResolver + `gh` CLI:
 * 1. Single `remote.<name>.gh-resolved` mark (`base` -> that remote's URL, else that OWNER/REPO)
 * 2. `upstream` remote before `origin`
 * 3. First remote alphabetically
 */
export function resolveDefaultRepoFromConfig(configOutput, envGhRepo) {
  if (typeof envGhRepo === "string" && envGhRepo.trim()) {
    return normalizeRepo(envGhRepo);
  }

  const { urls, ghResolved } = parseRemoteConfig(configOutput);
  const validMarks = [];
  for (const [remoteName, markValue] of ghResolved.entries()) {
    if (urls.has(remoteName)) {
      validMarks.push({ remoteName, remoteUrl: urls.get(remoteName), value: markValue });
    }
  }

  if (validMarks.length === 1) {
    const [mark] = validMarks;
    if (mark.value === "base") {
      return normalizeRepo(mark.remoteUrl);
    }
    return normalizeRepo(mark.value);
  }

  for (const preferred of ["upstream", "origin"]) {
    const url = urls.get(preferred);
    if (url) return normalizeRepo(url);
  }

  const first = [...urls.entries()].sort(([a], [b]) => a.localeCompare(b))[0];
  return first ? normalizeRepo(first[1]) : null;
}

function readGitRemoteConfig(cwd) {
  try {
    return NodeChildProcess.execFileSync(
      "git",
      ["-C", cwd, "config", "--get-regexp", "^remote\\..*\\.(url|pushurl|gh-resolved)$"],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }
}

function readGitBranchPushRemote(cwd) {
  try {
    const branch = NodeChildProcess.execFileSync(
      "git",
      ["-C", cwd, "symbolic-ref", "--short", "HEAD"],
      {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (!branch) return "origin";

    for (const key of [
      `branch.${branch}.pushRemote`,
      "remote.pushDefault",
      `branch.${branch}.remote`,
    ]) {
      try {
        const value = NodeChildProcess.execFileSync("git", ["-C", cwd, "config", "--get", key], {
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (value) return value;
      } catch {
        // Key unset; continue to next fallback.
      }
    }
    return "origin";
  } catch {
    return "origin";
  }
}

/**
 * Split a shell command into pipeline/list segments while respecting quotes and escapes.
 */
export function splitShellSegments(command) {
  const segments = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];

    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }

    if (ch === "\\" && next !== undefined) {
      current += ch + next;
      i++;
      continue;
    }

    if (quote === '"') {
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === "\n" || ch === ";") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i++;
      continue;
    }

    if (ch === "|") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}

/**
 * Tokenize a single shell command segment while respecting single/double quotes and backslash escapes.
 */
export function tokenizeShell(segment) {
  const tokens = [];
  let current = "";
  let inToken = false;
  let quote = null;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    const next = segment[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\" || next === "$" || next === "`")) {
        current += next;
        i++;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "\\" && next !== undefined) {
      current += next;
      inToken = true;
      i++;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (inToken) tokens.push(current);
  return tokens;
}

/**
 * Strip leading shell env assignments (`FOO=bar cmd ...`) and wrapper commands (`env`, `command`, `exec`, `nohup`, `timeout`, `sudo`).
 */
function stripCommandPrefixes(tokens, inheritedEnv) {
  const env = { ...inheritedEnv };
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    const envAssign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(tok);
    if (envAssign) {
      env[envAssign[1]] = envAssign[2];
      idx++;
      continue;
    }

    const base = NodePath.basename(tok);
    if (base === "env" || base === "command" || base === "exec" || base === "nohup") {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith("-")) {
        if ((tokens[idx] === "-u" || tokens[idx] === "-C") && idx + 1 < tokens.length) idx += 2;
        else idx++;
      }
      continue;
    }
    break;
  }

  return { tokens: tokens.slice(idx), env };
}

function defaultGitDeps() {
  return {
    readRemoteConfig: readGitRemoteConfig,
    readBranchPushRemote: readGitBranchPushRemote,
  };
}

function checkDefaultRepoFailClosed(cwd, envGhRepo, gitDeps) {
  if (typeof envGhRepo === "string" && envGhRepo.trim()) {
    const normalized = normalizeRepo(envGhRepo);
    if (normalized === BLOCKED_REPO) {
      return { blocked: true, reason: BLOCK_REASON };
    }
    if (normalized) return { blocked: false };
    return {
      blocked: true,
      reason: `${BLOCK_REASON} (Unrecognized GH_REPO value: ${envGhRepo})`,
    };
  }

  const configOutput = gitDeps.readRemoteConfig(cwd);
  if (configOutput === null) {
    return {
      blocked: true,
      reason: `${BLOCK_REASON} (Could not verify git remotes in ${cwd} to confirm PR target is not ${BLOCKED_REPO}.)`,
    };
  }

  const resolved = resolveDefaultRepoFromConfig(configOutput, undefined);
  if (!resolved || resolved === BLOCKED_REPO) {
    return {
      blocked: true,
      reason: `${BLOCK_REASON} (Resolved PR target: ${resolved ?? "unknown"}.)`,
    };
  }

  return { blocked: false };
}

function checkGhSegment(tokens, cwd, env, gitDeps) {
  // Parse global flags and locate subcommands.
  let explicitRepo = null;
  const positional = [];

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--") {
      positional.push(...tokens.slice(i + 1));
      break;
    }
    if (tok === "-R" || tok === "--repo") {
      explicitRepo = tokens[i + 1] ?? "";
      i++;
      continue;
    }
    if (tok.startsWith("--repo=")) {
      explicitRepo = tok.slice("--repo=".length);
      continue;
    }
    if (tok.startsWith("-R") && tok.length > 2) {
      explicitRepo = tok.slice(2);
      continue;
    }
    if (tok.startsWith("-")) {
      // Skip value for known value-taking gh flags so flag values aren't mistaken for subcommands.
      if (
        [
          "-t",
          "--title",
          "-b",
          "--body",
          "-F",
          "--body-file",
          "-B",
          "--base",
          "-H",
          "--head",
          "-a",
          "--assignee",
          "-l",
          "--label",
          "-m",
          "--milestone",
          "-p",
          "--project",
          "-r",
          "--reviewer",
          "-T",
          "--template",
          "-X",
          "--method",
          "-f",
          "--field",
          "--raw-field",
          "--input",
          "--hostname",
        ].includes(tok)
      ) {
        i++;
      }
      continue;
    }
    positional.push(tok);
  }

  const [cmd1, cmd2, ...restPositional] = positional;

  // 1. `gh pr create`
  if (cmd1 === "pr" && cmd2 === "create") {
    if (explicitRepo !== null) {
      if (isBlockedRepo(explicitRepo)) {
        return { blocked: true, reason: BLOCK_REASON };
      }
      return { blocked: false };
    }
    return checkDefaultRepoFailClosed(cwd, env.GH_REPO, gitDeps);
  }

  // 2. `gh repo set-default pingdotgg/t3code` (or `upstream` pointing to it)
  if (cmd1 === "repo" && cmd2 === "set-default") {
    const target = restPositional[0];
    if (target) {
      if (isBlockedRepo(target)) {
        return { blocked: true, reason: BLOCK_REASON };
      }
      const configOutput = gitDeps.readRemoteConfig(cwd);
      if (configOutput) {
        const { urls } = parseRemoteConfig(configOutput);
        if (urls.has(target) && isBlockedRepo(urls.get(target))) {
          return { blocked: true, reason: BLOCK_REASON };
        }
      }
    }
  }

  // 3. `gh api` creating a PR on `pingdotgg/t3code`
  if (cmd1 === "api") {
    const endpoint = cmd2 ?? "";
    const normalizedEndpoint = endpoint.replace(/^\/+/, "").toLowerCase();

    let method = null;
    let hasBodyFlag = false;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === "-X" || tok === "--method") {
        method = (tokens[i + 1] ?? "").toUpperCase();
        i++;
      } else if (tok.startsWith("-X") && tok.length > 2) {
        method = tok.slice(2).toUpperCase();
      } else if (tok.startsWith("--method=")) {
        method = tok.slice("--method=".length).toUpperCase();
      } else if (
        tok === "-f" ||
        tok === "-F" ||
        tok === "--field" ||
        tok === "--raw-field" ||
        tok === "--input" ||
        tok.startsWith("-f") ||
        tok.startsWith("-F") ||
        tok.startsWith("--field=") ||
        tok.startsWith("--raw-field=") ||
        tok.startsWith("--input=")
      ) {
        hasBodyFlag = true;
      }
    }

    const effectiveMethod = method ?? (hasBodyFlag ? "POST" : "GET");
    if (
      normalizedEndpoint === `repos/${BLOCKED_REPO}/pulls` ||
      normalizedEndpoint.startsWith(`repos/${BLOCKED_REPO}/pulls?`)
    ) {
      if (effectiveMethod !== "GET" && effectiveMethod !== "HEAD") {
        return { blocked: true, reason: BLOCK_REASON };
      }
    }

    if (normalizedEndpoint === "graphql") {
      const joined = tokens.join(" ");
      if (/\bcreatePullRequest\b/i.test(joined) && joined.toLowerCase().includes(BLOCKED_REPO)) {
        return { blocked: true, reason: BLOCK_REASON };
      }
    }
  }

  return { blocked: false };
}

function checkGitPushSegment(tokens, cwd, gitDeps) {
  let effectiveCwd = cwd;
  let subcmdIdx = -1;

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "-C" && i + 1 < tokens.length) {
      effectiveCwd = NodePath.resolve(effectiveCwd, tokens[i + 1]);
      i++;
      continue;
    }
    if (
      ["-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(tok) &&
      i + 1 < tokens.length
    ) {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    subcmdIdx = i;
    break;
  }

  if (subcmdIdx === -1 || tokens[subcmdIdx] !== "push") {
    return { blocked: false };
  }

  // Extract the first positional argument after `push` (the remote or URL).
  let remoteArg = null;
  for (let i = subcmdIdx + 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--") {
      remoteArg = tokens[i + 1] ?? null;
      break;
    }
    if (
      ["-o", "--push-option", "--receive-pack", "--exec", "--repo"].includes(tok) &&
      i + 1 < tokens.length
    ) {
      if (tok === "--repo") remoteArg = tokens[i + 1];
      i++;
      continue;
    }
    if (tok.startsWith("--repo=")) {
      remoteArg = tok.slice("--repo=".length);
      continue;
    }
    if (tok.startsWith("-")) continue;
    remoteArg = tok;
    break;
  }

  if (remoteArg && isBlockedRepo(remoteArg)) {
    return { blocked: true, reason: BLOCK_REASON };
  }

  const configOutput = gitDeps.readRemoteConfig(effectiveCwd);
  if (configOutput) {
    const { urls, pushUrls } = parseRemoteConfig(configOutput);
    const remoteName = remoteArg ?? gitDeps.readBranchPushRemote(effectiveCwd);
    const targetUrl = pushUrls.get(remoteName) ?? urls.get(remoteName);
    if (targetUrl && isBlockedRepo(targetUrl)) {
      return { blocked: true, reason: BLOCK_REASON };
    }
    if (urls.has(remoteName) && isBlockedRepo(urls.get(remoteName))) {
      return { blocked: true, reason: BLOCK_REASON };
    }
  }

  return { blocked: false };
}

function checkHttpClientSegment(tokens) {
  const joined = tokens.join(" ");
  const targetsUpstreamPulls = new RegExp(
    `(?:api\\.github\\.com/repos/|github\\.com/)${BLOCKED_REPO}/pulls\\b`,
    "i",
  ).test(joined);
  if (!targetsUpstreamPulls) return { blocked: false };

  const hasExplicitGet = tokens.some(
    (tok, i) =>
      ((tok === "-X" || tok === "--request") && /^(GET|HEAD)$/i.test(tokens[i + 1] ?? "")) ||
      (tok.startsWith("-X") && /^(GET|HEAD)$/i.test(tok.slice(2))),
  );
  const hasWriteFlag = tokens.some(
    (tok, i) =>
      ((tok === "-X" || tok === "--request") && /^POST$/i.test(tokens[i + 1] ?? "")) ||
      (tok.startsWith("-X") && /^POST$/i.test(tok.slice(2))) ||
      /^--(request|method)=POST$/i.test(tok) ||
      tok === "-d" ||
      (tok.startsWith("-d") && tok.length > 2 && !tok.startsWith("--")) ||
      tok === "-F" ||
      (tok.startsWith("-F") && tok.length > 2 && !tok.startsWith("--")) ||
      tok === "--form" ||
      tok === "--json" ||
      tok === "--data" ||
      tok.startsWith("--data-") ||
      tok.startsWith("--data=") ||
      tok === "--post-data" ||
      tok === "--post-file" ||
      tok === "POST",
  );

  if (hasWriteFlag && !hasExplicitGet) {
    return { blocked: true, reason: BLOCK_REASON };
  }

  return { blocked: false };
}

/**
 * Extract command substitutions (`$(...)` and `` `...` ``) outside single quotes.
 */
function extractCommandSubstitutions(command) {
  const subs = [];
  let quote = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }

    if (ch === "\\" && next !== undefined) {
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = quote === ch ? null : quote === null ? ch : quote;
      continue;
    }

    if (ch === "$" && next === "(") {
      let depth = 1;
      let start = i + 2;
      let j = start;
      let innerQuote = null;
      for (; j < command.length && depth > 0; j++) {
        const c = command[j];
        if (innerQuote === "'") {
          if (c === "'") innerQuote = null;
          continue;
        }
        if (c === "\\" && j + 1 < command.length) {
          j++;
          continue;
        }
        if (c === "'" || c === '"') {
          innerQuote = innerQuote === c ? null : innerQuote === null ? c : innerQuote;
          continue;
        }
        if (!innerQuote) {
          if (c === "(") depth++;
          else if (c === ")") depth--;
        }
      }
      if (depth === 0) {
        const body = command.slice(start, j - 1).trim();
        if (body) subs.push(body);
        i = j - 1;
      }
      continue;
    }

    if (ch === "`") {
      let j = i + 1;
      for (; j < command.length; j++) {
        if (command[j] === "\\" && j + 1 < command.length) {
          j++;
          continue;
        }
        if (command[j] === "`") break;
      }
      if (j < command.length) {
        const body = command.slice(i + 1, j).trim();
        if (body) subs.push(body);
        i = j;
      }
    }
  }

  return subs;
}

/**
 * Inspect a shell command string for any attempt to open a PR on or push to `pingdotgg/t3code`.
 */
export function checkShellCommand(
  command,
  cwd = process.cwd(),
  baseEnv = process.env,
  gitDeps = defaultGitDeps(),
) {
  if (typeof command !== "string" || !command.trim()) {
    return { blocked: false };
  }

  let effectiveCwd = cwd;
  const sessionEnv = { ...baseEnv };
  const segments = splitShellSegments(command);

  for (const segment of segments) {
    for (const sub of extractCommandSubstitutions(segment)) {
      const subRes = checkShellCommand(sub, effectiveCwd, sessionEnv, gitDeps);
      if (subRes.blocked) return subRes;
    }

    const rawTokens = tokenizeShell(segment);
    if (rawTokens.length === 0) continue;

    const { tokens, env } = stripCommandPrefixes(rawTokens, sessionEnv);
    if (tokens.length === 0) {
      // Bare assignment like `GH_REPO=...` persists in sessionEnv for subsequent segments.
      Object.assign(sessionEnv, env);
      continue;
    }

    const bin = NodePath.basename(tokens[0]);

    // Track `cd <dir>` across chained commands.
    if (bin === "cd" && tokens[1] && !tokens[1].startsWith("-")) {
      effectiveCwd = NodePath.resolve(effectiveCwd, tokens[1]);
      continue;
    }

    // Track `export GH_REPO=...` across chained commands.
    if (bin === "export") {
      for (const tok of tokens.slice(1)) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(tok);
        if (m) sessionEnv[m[1]] = m[2];
      }
      continue;
    }

    // Recursively inspect `sh -c '...'`, `bash -c '...'`, `zsh -c '...'`, `eval '...'`.
    if (["sh", "bash", "zsh", "dash"].includes(bin)) {
      const cIdx = tokens.findIndex((t, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(t));
      if (cIdx !== -1 && tokens[cIdx + 1]) {
        const inner = checkShellCommand(tokens[cIdx + 1], effectiveCwd, env, gitDeps);
        if (inner.blocked) return inner;
      }
    } else if (bin === "eval" && tokens.length > 1) {
      const inner = checkShellCommand(tokens.slice(1).join(" "), effectiveCwd, env, gitDeps);
      if (inner.blocked) return inner;
    }

    // Check `acp-mcp-call pull_request_create` / `$T3_ACP_MCP_CALL pull_request_create`.
    const acpIdx = tokens.findIndex((t) => t === "acp-mcp-call" || /T3_ACP_MCP_CALL/i.test(t));
    if (acpIdx !== -1 && tokens[acpIdx + 1] === "pull_request_create") {
      const res = checkDefaultRepoFailClosed(effectiveCwd, env.GH_REPO, gitDeps);
      if (res.blocked) return res;
    }

    if (bin === "gh") {
      const res = checkGhSegment(tokens, effectiveCwd, env, gitDeps);
      if (res.blocked) return res;
    } else if (bin === "git") {
      const res = checkGitPushSegment(tokens, effectiveCwd, gitDeps);
      if (res.blocked) return res;
    } else if (["curl", "http", "https", "xh", "wget"].includes(bin)) {
      const res = checkHttpClientSegment(tokens);
      if (res.blocked) return res;
    }
  }

  return { blocked: false };
}

function parseMaybeJsonObject(value) {
  if (value && typeof value === "object") return value;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function isPullRequestCreateMcpCall(toolName, toolInput) {
  const normalizedName = String(toolName ?? "").toLowerCase();
  if (normalizedName === "pull_request_create" || normalizedName.endsWith("_pull_request_create")) {
    return true;
  }

  const inputObj = parseMaybeJsonObject(toolInput);
  if (inputObj) {
    // T3 Code deferred tool wrapper: `tool_call({ name: "pull_request_create", arguments: {...} })`
    const innerName = String(
      inputObj.name ?? inputObj.ToolName ?? inputObj.toolName ?? inputObj.tool_name ?? "",
    ).toLowerCase();
    if (innerName === "pull_request_create" || innerName.endsWith("_pull_request_create")) {
      return true;
    }
    const nestedArgs = parseMaybeJsonObject(
      inputObj.Arguments ?? inputObj.arguments ?? inputObj.args ?? inputObj.params,
    );
    if (nestedArgs) {
      const nestedName = String(nestedArgs.name ?? "").toLowerCase();
      if (nestedName === "pull_request_create") return true;
    }
  }

  return false;
}

/**
 * Inspect an MCP tool invocation for any attempt to open a PR on `pingdotgg/t3code`.
 */
export function checkMcpCall(
  toolName,
  toolInput,
  cwd = process.cwd(),
  baseEnv = process.env,
  gitDeps = defaultGitDeps(),
) {
  if (!isPullRequestCreateMcpCall(toolName, toolInput)) {
    return { blocked: false };
  }

  // Check any explicit repo field if a future or custom MCP tool accepts one.
  const inputObj = parseMaybeJsonObject(toolInput) ?? {};
  const nestedArgs =
    parseMaybeJsonObject(
      inputObj.arguments ?? inputObj.Arguments ?? inputObj.args ?? inputObj.params,
    ) ?? {};
  for (const candidate of [
    inputObj.repo,
    inputObj.repository,
    nestedArgs.repo,
    nestedArgs.repository,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      if (isBlockedRepo(candidate)) {
        return { blocked: true, reason: BLOCK_REASON };
      }
      return { blocked: false };
    }
  }

  // `pull_request_create` uses the workspace's resolved default repository.
  return checkDefaultRepoFailClosed(cwd, baseEnv.GH_REPO, gitDeps);
}

/**
 * Evaluate any harness stdin JSON payload and return `{ blocked, reason? }`.
 */
export function evaluateHookPayload(payload, baseEnv = process.env, gitDeps = defaultGitDeps()) {
  if (!payload || typeof payload !== "object") {
    return { blocked: false };
  }

  const cwd =
    payload.cwd ??
    (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined) ??
    (Array.isArray(payload.workspace_roots) ? payload.workspace_roots[0] : undefined) ??
    process.cwd();

  const toolName = payload.toolCall?.name ?? payload.tool_name ?? payload.toolName ?? "";

  const toolInput =
    payload.toolCall?.args ??
    payload.tool_input ??
    payload.toolInput ??
    payload.arguments ??
    payload.params ??
    {};

  // 1. Check MCP `pull_request_create` calls.
  const mcpCheck = checkMcpCall(toolName, toolInput, cwd, baseEnv, gitDeps);
  if (mcpCheck.blocked) return mcpCheck;

  // 2. Check shell command executions across all harness input shapes.
  const command =
    payload.command ?? toolInput?.CommandLine ?? toolInput?.command ?? toolInput?.cmd ?? null;

  if (typeof command === "string" && command.trim()) {
    return checkShellCommand(command, cwd, baseEnv, gitDeps);
  }

  return { blocked: false };
}

function formatResponse(format, result) {
  switch (format) {
    case "antigravity":
      return {
        exitCode: 0,
        stdout: JSON.stringify(
          result.blocked ? { decision: "deny", reason: result.reason } : { decision: "allow" },
        ),
      };

    case "cursor":
      return {
        exitCode: 0,
        stdout: JSON.stringify(
          result.blocked
            ? {
                permission: "deny",
                user_message: result.reason,
                agent_message: result.reason,
              }
            : { permission: "allow" },
        ),
      };

    case "claude":
    case "codex":
    default:
      if (result.blocked) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: result.reason,
            },
          }),
        };
      }
      return { exitCode: 0, stdout: "" };
  }
}

async function main() {
  const args = process.argv.slice(2);
  let format = "claude";
  const fmtIdx = args.indexOf("--format");
  if (fmtIdx !== -1 && args[fmtIdx + 1]) {
    format = args[fmtIdx + 1];
  }

  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
  }

  let payload = {};
  if (raw.trim()) {
    payload = JSON.parse(raw);
  }

  const result = evaluateHookPayload(payload);
  const response = formatResponse(format, result);
  if (response.stdout) {
    process.stdout.write(`${response.stdout}\n`);
  }
  process.exit(response.exitCode);
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    const reason = `${BLOCK_REASON} (Hook error: ${err instanceof Error ? err.message : String(err)})`;
    const args = process.argv.slice(2);
    const fmtIdx = args.indexOf("--format");
    const format = fmtIdx !== -1 && args[fmtIdx + 1] ? args[fmtIdx + 1] : "claude";
    const response = formatResponse(format, { blocked: true, reason });
    if (response.stdout) {
      process.stdout.write(`${response.stdout}\n`);
    }
    process.exit(format === "antigravity" || format === "cursor" ? 0 : 2);
  });
}
