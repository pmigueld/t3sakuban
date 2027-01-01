import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  checkMcpCall,
  checkShellCommand,
  evaluateHookPayload,
  normalizeRepo,
  resolveDefaultRepoFromConfig,
} from "./block-upstream-pr.mjs";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const HOOK_SCRIPT = NodePath.join(__dirname, "block-upstream-pr.mjs");
const REPO_ROOT = NodePath.resolve(__dirname, "../..");
const PRE_PUSH_HOOK = NodePath.join(REPO_ROOT, ".vite-hooks/pre-push");

const UNMARKED_FORK_CONFIG = [
  "remote.origin.url https://github.com/pmigueld/t3sakuban",
  "remote.upstream.url https://github.com/pingdotgg/t3code",
].join("\n");

const MARKED_FORK_CONFIG = [
  "remote.origin.url https://github.com/pmigueld/t3sakuban",
  "remote.origin.gh-resolved base",
  "remote.upstream.url https://github.com/pingdotgg/t3code",
  "remote.upstream.pushurl no_push",
].join("\n");

function makeGitDeps(configOutput, branchPushRemote = "origin") {
  return {
    readRemoteConfig: () => configOutput,
    readBranchPushRemote: () => branchPushRemote,
  };
}

NodeTest.describe("normalizeRepo", () => {
  NodeTest.it("normalizes slugs, HTTPS, and SSH URLs", () => {
    NodeAssert.equal(normalizeRepo("pingdotgg/t3code"), "pingdotgg/t3code");
    NodeAssert.equal(normalizeRepo("PingDotGG/T3Code.git"), "pingdotgg/t3code");
    NodeAssert.equal(normalizeRepo("https://github.com/pingdotgg/t3code.git"), "pingdotgg/t3code");
    NodeAssert.equal(
      normalizeRepo("https://github.com/pingdotgg/t3code/pulls"),
      "pingdotgg/t3code",
    );
    NodeAssert.equal(normalizeRepo("git@github.com:pingdotgg/t3code.git"), "pingdotgg/t3code");
    NodeAssert.equal(normalizeRepo("ssh://git@github.com/pingdotgg/t3code"), "pingdotgg/t3code");
    NodeAssert.equal(normalizeRepo("github.com/pmigueld/t3sakuban"), "pmigueld/t3sakuban");
  });
});

NodeTest.describe("resolveDefaultRepoFromConfig", () => {
  NodeTest.it("resolves upstream before origin when unmarked (matching gh and T3 Code)", () => {
    NodeAssert.equal(resolveDefaultRepoFromConfig(UNMARKED_FORK_CONFIG), "pingdotgg/t3code");
  });

  NodeTest.it("resolves origin when remote.origin.gh-resolved=base is set", () => {
    NodeAssert.equal(resolveDefaultRepoFromConfig(MARKED_FORK_CONFIG), "pmigueld/t3sakuban");
  });
});

NodeTest.describe("checkShellCommand", () => {
  NodeTest.it("blocks explicit gh pr create against pingdotgg/t3code", () => {
    for (const cmd of [
      "gh pr create -R pingdotgg/t3code --title test --body hi",
      "gh pr create --repo=https://github.com/pingdotgg/t3code --fill",
      "gh -R pingdotgg/t3code pr create --title test",
      "GH_REPO=pingdotgg/t3code gh pr create --title test",
      "env GH_REPO=pingdotgg/t3code gh pr create --title test",
      "export GH_REPO=pingdotgg/t3code && gh pr create --title test",
      "bash -c 'gh pr create --repo pingdotgg/t3code --fill'",
      "url=$(gh pr create -R pingdotgg/t3code --fill)",
    ]) {
      const res = checkShellCommand(cmd, "/tmp", {}, makeGitDeps(MARKED_FORK_CONFIG));
      NodeAssert.equal(res.blocked, true, `expected blocked: ${cmd}`);
    }
  });

  NodeTest.it(
    "blocks implicit gh pr create when repo defaults to upstream or cannot be verified",
    () => {
      const unmarked = checkShellCommand(
        "gh pr create --title test --body hi",
        "/tmp",
        {},
        makeGitDeps(UNMARKED_FORK_CONFIG),
      );
      NodeAssert.equal(unmarked.blocked, true);

      const unreadable = checkShellCommand(
        "gh pr create --title test --body hi",
        "/tmp",
        {},
        makeGitDeps(null),
      );
      NodeAssert.equal(unreadable.blocked, true);
    },
  );

  NodeTest.it(
    "allows gh pr create targeting the fork even if body mentions pingdotgg/t3code",
    () => {
      const explicit = checkShellCommand(
        'gh pr create --repo pmigueld/t3sakuban --title "sync" --body "Synced from pingdotgg/t3code"',
        "/tmp",
        {},
        makeGitDeps(UNMARKED_FORK_CONFIG),
      );
      NodeAssert.equal(explicit.blocked, false);

      const markedDefault = checkShellCommand(
        'gh pr create --title "sync" --body "Synced from pingdotgg/t3code"',
        "/tmp",
        {},
        makeGitDeps(MARKED_FORK_CONFIG),
      );
      NodeAssert.equal(markedDefault.blocked, false);
    },
  );

  NodeTest.it(
    "blocks gh api and curl POSTs creating upstream PRs, while allowing GET reads",
    () => {
      NodeAssert.equal(
        checkShellCommand(
          "gh api repos/pingdotgg/t3code/pulls -f title=hi -f head=a -f base=main",
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkShellCommand(
          "gh api -XPOST /repos/pingdotgg/t3code/pulls",
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkShellCommand(
          'curl -X POST https://api.github.com/repos/pingdotgg/t3code/pulls -d "{}"',
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkShellCommand(
          "gh api repos/pingdotgg/t3code/pulls",
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        false,
      );
      NodeAssert.equal(
        checkShellCommand(
          "gh pr view 123 -R pingdotgg/t3code",
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        false,
      );
    },
  );

  NodeTest.it(
    "blocks git push to upstream/pingdotgg/t3code while allowing fetch and origin push",
    () => {
      for (const cmd of [
        "git push upstream main",
        "git push -u upstream feat/foo",
        "git push https://github.com/pingdotgg/t3code.git main",
        "git push git@github.com:pingdotgg/t3code.git HEAD",
        "git push",
      ]) {
        const pushRemote = cmd === "git push" ? "upstream" : "origin";
        const res = checkShellCommand(cmd, "/tmp", {}, makeGitDeps(MARKED_FORK_CONFIG, pushRemote));
        NodeAssert.equal(res.blocked, true, `expected blocked: ${cmd}`);
      }

      for (const cmd of [
        "git fetch upstream main --no-tags",
        "git push origin main",
        "git push -u origin sync/upstream-2027-01-01",
        'git commit -m "sync from pingdotgg/t3code"',
      ]) {
        const res = checkShellCommand(cmd, "/tmp", {}, makeGitDeps(MARKED_FORK_CONFIG, "origin"));
        NodeAssert.equal(res.blocked, false, `expected allowed: ${cmd}`);
      }
    },
  );

  NodeTest.it(
    "blocks acp-mcp-call pull_request_create when default repo resolves to upstream",
    () => {
      NodeAssert.equal(
        checkShellCommand(
          'node cli.js acp-mcp-call pull_request_create \'{"title":"hi"}\'',
          "/tmp",
          {},
          makeGitDeps(UNMARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkShellCommand(
          'node cli.js acp-mcp-call pull_request_create \'{"title":"hi"}\'',
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        false,
      );
    },
  );
});

NodeTest.describe("checkMcpCall & evaluateHookPayload", () => {
  NodeTest.it(
    "blocks direct and tool_call-wrapped pull_request_create when repo defaults to upstream",
    () => {
      NodeAssert.equal(
        checkMcpCall(
          "pull_request_create",
          { title: "hi" },
          "/tmp",
          {},
          makeGitDeps(UNMARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkMcpCall(
          "mcp_t3-code_tool_call",
          { name: "pull_request_create", arguments: { title: "hi" } },
          "/tmp",
          {},
          makeGitDeps(UNMARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkMcpCall(
          "mcp_tool",
          { ToolName: "tool_call", Arguments: JSON.stringify({ name: "pull_request_create" }) },
          "/tmp",
          {},
          makeGitDeps(UNMARKED_FORK_CONFIG),
        ).blocked,
        true,
      );
      NodeAssert.equal(
        checkMcpCall(
          "mcp_t3-code_tool_call",
          { name: "pull_request_create", arguments: { title: "hi" } },
          "/tmp",
          {},
          makeGitDeps(MARKED_FORK_CONFIG),
        ).blocked,
        false,
      );
      NodeAssert.equal(
        checkMcpCall(
          "mcp_t3-code_tool_call",
          { name: "pull_request_list", arguments: {} },
          "/tmp",
          {},
          makeGitDeps(UNMARKED_FORK_CONFIG),
        ).blocked,
        false,
      );
    },
  );

  NodeTest.it("handles Antigravity, Claude, Codex, and Cursor CLI formats end-to-end", () => {
    const agyDeny = JSON.parse(
      NodeChildProcess.execFileSync(process.execPath, [HOOK_SCRIPT, "--format", "antigravity"], {
        input: JSON.stringify({
          cwd: REPO_ROOT,
          toolCall: {
            name: "run_command",
            args: { CommandLine: "gh pr create -R pingdotgg/t3code --title nope" },
          },
        }),
        encoding: "utf8",
      }),
    );
    NodeAssert.equal(agyDeny.decision, "deny");

    const agyAllow = JSON.parse(
      NodeChildProcess.execFileSync(process.execPath, [HOOK_SCRIPT, "--format", "antigravity"], {
        input: JSON.stringify({
          cwd: REPO_ROOT,
          toolCall: {
            name: "run_command",
            args: { CommandLine: "gh pr create -R pmigueld/t3sakuban --title ok" },
          },
        }),
        encoding: "utf8",
      }),
    );
    NodeAssert.equal(agyAllow.decision, "allow");

    const claudeDeny = JSON.parse(
      NodeChildProcess.execFileSync(process.execPath, [HOOK_SCRIPT, "--format", "claude"], {
        input: JSON.stringify({
          cwd: REPO_ROOT,
          tool_name: "Bash",
          tool_input: { command: "gh pr create --repo pingdotgg/t3code --fill" },
        }),
        encoding: "utf8",
      }),
    );
    NodeAssert.equal(claudeDeny.hookSpecificOutput.permissionDecision, "deny");

    const codexAllow = NodeChildProcess.execFileSync(
      process.execPath,
      [HOOK_SCRIPT, "--format", "codex"],
      {
        input: JSON.stringify({
          cwd: REPO_ROOT,
          tool_name: "shell",
          tool_input: { command: "git fetch upstream main" },
        }),
        encoding: "utf8",
      },
    );
    NodeAssert.equal(codexAllow, "");

    const cursorDeny = JSON.parse(
      NodeChildProcess.execFileSync(process.execPath, [HOOK_SCRIPT, "--format", "cursor"], {
        input: JSON.stringify({
          cwd: REPO_ROOT,
          command: "git push upstream main",
        }),
        encoding: "utf8",
      }),
    );
    NodeAssert.equal(cursorDeny.permission, "deny");
  });

  NodeTest.it("evaluates evaluateHookPayload cleanly for unrelated tools", () => {
    NodeAssert.equal(
      evaluateHookPayload({
        cwd: REPO_ROOT,
        toolCall: { name: "read_file", args: { Path: "/tmp/a" } },
      }).blocked,
      false,
    );
  });
});

NodeTest.describe("git pre-push hook", () => {
  NodeTest.it("blocks pushing to pingdotgg/t3code and allows pushing to pmigueld/t3sakuban", () => {
    NodeAssert.throws(() => {
      NodeChildProcess.execFileSync(
        PRE_PUSH_HOOK,
        ["upstream", "https://github.com/pingdotgg/t3code.git"],
        { stdio: "pipe" },
      );
    });

    NodeChildProcess.execFileSync(
      PRE_PUSH_HOOK,
      ["origin", "https://github.com/pmigueld/t3sakuban.git"],
      { stdio: "pipe" },
    );
  });
});
