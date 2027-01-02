import { describe, expect, it } from "vite-plus/test";
import {
  alignmentTargets,
  artifactWikilinkTarget,
  buildStatechartMermaid,
  defaultStatechartTemplate,
  diagramNameFromPath,
  diffCompiledContextBlocks,
  extractExcalidrawPngEnvelope,
  extractPngTextChunk,
  parsePngDimensions,
  parseStatechartConfig,
  statechartNameFromPath,
  statechartToMermaid,
  summarizeExcalidrawScene,
  type SpecArtifactDescriptor,
  buildColumns,
  buildSpecContinuationMessage,
  buildWorkspace,
  cardLights,
  columnNeighbor,
  compileContext,
  contextDrift,
  diffCompiledContexts,
  hashText,
  insertSection,
  listProposals,
  merge,
  moveSection,
  parseChapter,
  parseCompiledContextPrompt,
  relocateSection,
  replaceSectionSource,
  resolveLink,
  resolveMerge,
  setSectionStatus,
  shiftSectionLevel,
  withChildSlot,
} from "./index.ts";

describe("sakuban parse", () => {
  it("parses frontmatter, headings, markers, legacy card markers, wikilinks, BOM, CRLF, and fenced blocks", () => {
    const content = [
      "\ufeff---",
      "title: Architecture",
      "context: always",
      "---",
      "",
      "Chapter preamble with [[02-auth#login]].",
      "",
      '# Overview <!-- section:id="overview" status="ready" -->',
      "Intro referencing [[#details]] and `[[ignored#code]]`.",
      "",
      "```markdown",
      "# Not a heading",
      "[[not-a-link]]",
      "```",
      "",
      '## Details <!-- card:id="details" status="in-progress" context="always" -->',
      "Body text.",
    ].join("\r\n");

    const chapter = parseChapter({ path: "01-arch.md", content });
    expect(chapter.title).toBe("Architecture");
    expect(chapter.eol).toBe("\r\n");
    expect(chapter.bomLength).toBe(1);
    expect(chapter.pinned).toBe(true);
    expect(chapter.preambleLinks).toEqual([
      { chapter: "02-auth", sectionId: "login", label: null },
    ]);
    expect(chapter.sections).toHaveLength(2);

    const [overview, details] = chapter.sections;
    expect(overview?.id).toBe("overview");
    expect(overview?.status).toBe("ready");
    expect(overview?.links).toEqual([{ chapter: null, sectionId: "details", label: null }]);
    expect(details?.id).toBe("details");
    expect(details?.marker?.prefix).toBe("card");
    expect(details?.status).toBe("in-progress");
    expect(details?.pinned).toBe(true);
    expect(details?.parentId).toBe("overview");
    expect(details?.depth).toBe(1);
  });

  it("ignores headings inside unclosed fences", () => {
    const chapter = parseChapter({
      path: "01-test.md",
      content: "# First\n\n```\n## Inside unclosed fence\n",
    });
    expect(chapter.sections.map((s) => s.title)).toEqual(["First"]);
  });
});

describe("sakuban edit", () => {
  it("supports lossless replace, status update, insert, move, shift, and relocate", () => {
    const initial = [
      "# Alpha",
      "Alpha body.",
      "",
      "## Beta",
      "Beta body.",
      "",
      "## Gamma",
      "Gamma body.",
      "",
    ].join("\n");
    const chapter = parseChapter({ path: "01-spec.md", content: initial });
    const beta = chapter.sections[1]!;
    const gamma = chapter.sections[2]!;

    const replaced = replaceSectionSource(chapter, beta, "## Beta Revised\nUpdated body.");
    expect(replaced).toContain('## Beta Revised <!-- section:id="beta" -->\nUpdated body.');
    expect(replaced).toContain("# Alpha\nAlpha body.");

    const withStatus = setSectionStatus(chapter, beta, "done");
    expect(withStatus).toContain('## Beta <!-- section:id="beta" status="done" -->');

    const inserted = insertSection(chapter, { after: gamma, asChild: true, title: "Delta" });
    expect(inserted.content).toContain("### Delta");

    const moved = moveSection(chapter, gamma, "up");
    expect(moved).not.toBeNull();
    expect(moved!.indexOf("## Gamma")).toBeLessThan(moved!.indexOf("## Beta"));

    const demoted = shiftSectionLevel(chapter, gamma, 1);
    expect(demoted).toContain("### Gamma");

    const relocated = relocateSection(chapter, gamma, beta, "child");
    expect("refused" in relocated).toBe(false);
    if (!("refused" in relocated)) {
      const reparsed = parseChapter({ path: "01-spec.md", content: relocated.content });
      const movedGamma = reparsed.sections.find((s) => s.title === "Gamma");
      expect(movedGamma?.level).toBe(3);
      expect(movedGamma?.parentId).toBe("beta");
    }
  });
});

describe("sakuban context & drift", () => {
  it("compiles deterministic context, handles tag collisions, detects drift, and formats continuation", () => {
    const fileA = {
      path: "01-core.md",
      content: ["---", "context: always", "---", "# Rules", "Always validate inputs."].join("\n"),
      hash: hashText("a"),
      mtimeMs: 1,
    };
    const fileB = {
      path: "02-feature.md",
      content: [
        "# Feature",
        "Parent context.",
        "",
        "## Target",
        "Uses literal <target> tag and links to [[01-core#rules]].",
        "",
        "### Subtask",
        "Child detail.",
      ].join("\n"),
      hash: hashText("b"),
      mtimeMs: 1,
    };

    const ws1 = buildWorkspace([fileA, fileB]);
    expect(
      resolveLink(ws1, "02-feature", { chapter: "01-core", sectionId: "rules", label: null }),
    ).toEqual({
      kind: "section",
      ref: "01-core#rules",
      chapterKey: "01-core",
      sectionId: "rules",
    });

    const ctx1 = compileContext(ws1, "02-feature#target", "slice");
    expect(ctx1).not.toBeNull();
    expect(ctx1!.text).toContain("<sakuban_run-2 ");
    expect(ctx1!.text).toContain("<target-2 ");
    expect(ctx1!.coveredRefs).toEqual(["02-feature#target"]);

    const fileB2 = {
      ...fileB,
      content: fileB.content.replace("Uses literal <target> tag", "Uses updated <target> tag"),
      hash: hashText("b2"),
    };
    const ws2 = buildWorkspace([fileA, fileB2], ws1);
    const ctx2 = compileContext(ws2, "02-feature#target", "slice");
    expect(ctx2).not.toBeNull();
    expect(ctx2!.revision).not.toBe(ctx1!.revision);

    const drift = contextDrift(ctx1!.parts, ctx2!.parts);
    expect(drift).toEqual({ target: true, context: [] });

    const message = buildSpecContinuationMessage({
      sectionTitle: "Target",
      sectionRef: "02-feature#target",
      scope: "slice",
      previousRevision: ctx1!.revision,
      currentContext: ctx2!,
      changedParts: drift!,
    });
    expect(message).toContain("Target");
    expect(message).toContain("02-feature#target");
    expect(message).toContain(ctx1!.revision.slice(0, 8));
    expect(message).toContain(ctx2!.revision.slice(0, 8));
    expect(message).toContain("Uses updated <target> tag");
  });

  it("round-trips all block roles via parseCompiledContextPrompt even when body quotes </target>", () => {
    const pinnedFile = {
      path: "01-pinned.md",
      content: ["---", "context: always", "---", "# Rules", "Always validate."].join("\n"),
      hash: hashText("pinned"),
      mtimeMs: 1,
    };
    const refFile = {
      path: "02-ref.md",
      content: ["# Shared", "Shared definitions."].join("\n"),
      hash: hashText("ref"),
      mtimeMs: 1,
    };
    const targetFile = {
      path: "03-feature.md",
      content: [
        "Chapter preamble text.",
        "",
        "# Parent",
        "Parent body.",
        "",
        "## Target",
        "Quotes literal </target> closing tag and links [[02-ref#shared]].",
      ].join("\n"),
      hash: hashText("target"),
      mtimeMs: 1,
    };

    const ws = buildWorkspace([pinnedFile, refFile, targetFile]);
    const compiled = compileContext(ws, "03-feature#target", "slice");
    expect(compiled).not.toBeNull();
    expect(compiled!.text).toContain("<sakuban_run-2 ");

    const parsed = parseCompiledContextPrompt(compiled!.text);
    expect(parsed).not.toBeNull();
    expect(parsed!.targetRef).toBe("03-feature#target");
    expect(parsed!.scope).toBe("slice");
    expect(parsed!.revision).toBe(compiled!.revision);
    expect(parsed!.blocks.map((b) => b.role)).toEqual([
      "pinned",
      "preamble",
      "lineage",
      "reference",
      "target",
    ]);
    expect(parsed!.blocks.find((b) => b.role === "target")?.text).toContain(
      "Quotes literal </target> closing tag",
    );
  });

  it("diffCompiledContexts reports only target removed on deletion and 0 false changes on chapter rename", () => {
    const pinnedFile = {
      path: "01-pinned.md",
      content: ["---", "context: always", "---", "# Rules", "Keep invariant."].join("\n"),
      hash: hashText("pinned"),
      mtimeMs: 1,
    };
    const chapterV1 = {
      path: "02-auth.md",
      content: [
        "Auth preamble.",
        "",
        '# Auth <!-- section:id="auth" -->',
        "Parent body.",
        "",
        '## Login <!-- section:id="login-marker" -->',
        "Login body.",
      ].join("\n"),
      hash: hashText("auth-v1"),
      mtimeMs: 1,
    };
    const wsBefore = buildWorkspace([pinnedFile, chapterV1]);

    const chapterDeleted = {
      ...chapterV1,
      content: ["Auth preamble.", "", '# Auth <!-- section:id="auth" -->', "Parent body."].join(
        "\n",
      ),
      hash: hashText("auth-deleted"),
    };
    const wsDeleted = buildWorkspace([pinnedFile, chapterDeleted]);
    const deletedDiff = diffCompiledContexts(wsBefore, wsDeleted, "02-auth#login-marker", "slice");
    expect(deletedDiff.targetMissing).toBe(true);
    expect(deletedDiff.resolvedSectionRef).toBeNull();
    expect(deletedDiff.changes).toHaveLength(1);
    expect(deletedDiff.changes[0]?.role).toBe("target");
    expect(deletedDiff.changes[0]?.kind).toBe("removed");

    const chapterRenamed = {
      ...chapterV1,
      path: "02-identity.md",
    };
    const wsRenamed = buildWorkspace([pinnedFile, chapterRenamed]);
    const renamedDiff = diffCompiledContexts(wsBefore, wsRenamed, "02-auth#login-marker", "slice");
    expect(renamedDiff.targetMissing).toBe(false);
    expect(renamedDiff.resolvedSectionRef).toBe("02-identity#login-marker");
    expect(renamedDiff.changes).toEqual([]);
  });
});

describe("sakuban merge & proposals", () => {
  it("merges non-overlapping edits cleanly and resolves overlapping conflicts", () => {
    const base = ["line 1", "line 2", "line 3"].join("\n");
    const mine = ["line 1 edited", "line 2", "line 3"].join("\n");
    const theirs = ["line 1", "line 2", "line 3 edited"].join("\n");

    const clean = merge(base, mine, theirs);
    expect(clean).toEqual({
      clean: true,
      text: ["line 1 edited", "line 2", "line 3 edited"].join("\n"),
    });

    const conflictMine = ["line 1", "mine 2", "line 3"].join("\n");
    const conflictTheirs = ["line 1", "theirs 2", "line 3"].join("\n");
    const conflicted = merge(base, conflictMine, conflictTheirs);
    expect(conflicted.clean).toBe(false);
    if (!conflicted.clean) {
      expect(conflicted.conflicts).toHaveLength(1);
    }
    expect(resolveMerge(base, conflictMine, conflictTheirs, ["both"])).toBe(
      ["line 1", "mine 2", "theirs 2", "line 3"].join("\n"),
    );
  });

  it("reports oversized rewrites as one whole-file conflict and still resolves them", () => {
    const rewrite = (side: string) =>
      Array.from({ length: 20_000 }, (_, i) => `${side} ${i}`).join("\n");
    const [base, mine, theirs] = [rewrite("base"), rewrite("mine"), rewrite("theirs")];
    expect(merge(base, mine, theirs)).toEqual({
      clean: false,
      conflicts: [{ base, mine, theirs, mineDeleted: false, theirsDeleted: false }],
    });
    expect(resolveMerge(base, mine, theirs, ["theirs"])).toBe(theirs);
    expect(merge(base, mine, base)).toEqual({ clean: true, text: mine });

    const manyNewlines = `{"id":"a"}${"\n".repeat(160_000)}`;
    expect(merge(manyNewlines, manyNewlines, `${manyNewlines}x`)).toEqual({
      clean: true,
      text: `${manyNewlines}x`,
    });
    expect(resolveMerge(manyNewlines, `${manyNewlines}a`, `${manyNewlines}b`, ["theirs"])).toBe(
      `${manyNewlines}b`,
    );
  });

  it("extracts section change and addition proposals", () => {
    const base = "# Intro\nOld body.\n";
    const proposed = "# Intro\nNew body.\n\n## Added\nExtra section.\n";
    const result = listProposals([{ path: "01-intro.md", base, proposed }], () => base);
    expect(result.beyond).toEqual([]);
    expect(result.proposals.map((p) => p.kind)).toEqual(["change", "add"]);
    expect(result.proposals[0]?.key).toBe("01-intro.md#intro");
    expect(result.proposals[1]?.key).toBe("01-intro.md#added");
  });

  it("proposes statecharts as whole files instead of parsing them as Markdown", () => {
    const path = "statecharts/sign-in.machine.json";
    const base = defaultStatechartTemplate("sign-in");
    const edited = base.replace('"idle"', '"waiting"');
    // Would be listed as a section if the file went through the Markdown parser.
    const proposed = `${base}\n# Not a heading`;
    const list = (file: { base: string | null; proposed: string | null }, now: string | null) =>
      listProposals([{ path, ...file }], () => now);
    const whole = { key: path, path, title: "Sign In", sectionId: null, beforeId: null };

    expect(list({ base: null, proposed }, null)).toEqual({
      proposals: [
        {
          ...whole,
          kind: "new-chapter",
          base: "",
          current: "",
          proposed,
          insert: proposed,
          edited: false,
        },
      ],
      beyond: [],
    });
    expect(list({ base, proposed }, edited)).toEqual({
      proposals: [
        { ...whole, kind: "change", base, current: edited, proposed, insert: null, edited: true },
      ],
      beyond: [],
    });
    expect(list({ base, proposed }, base).proposals[0]?.edited).toBe(false);
    expect(list({ base, proposed: null }, base)).toEqual({
      proposals: [
        {
          ...whole,
          kind: "remove-chapter",
          base,
          current: base,
          proposed: "",
          insert: null,
          edited: false,
        },
      ],
      beyond: [],
    });

    expect(list({ base, proposed }, proposed)).toEqual({ proposals: [], beyond: [] });
    expect(list({ base, proposed: null }, null)).toEqual({ proposals: [], beyond: [] });
    expect(list({ base, proposed }, null)).toEqual({ proposals: [], beyond: [path] });
  });
});

describe("sakuban columns", () => {
  it("builds columns, child slots, neighbors, card lights, and alignment targets", () => {
    const ws = buildWorkspace([
      {
        path: "01-doc.md",
        content: ["# Root", "## Child A", "### Grandchild", "## Child B"].join("\n"),
        hash: hashText("doc"),
        mtimeMs: 1,
      },
    ]);

    const columns = buildColumns(ws);
    expect(columns).toHaveLength(3);
    expect(columns[0]?.groups[0]?.sections.map((s) => s.id)).toEqual(["root"]);
    expect(columns[1]?.groups[0]?.sections.map((s) => s.id)).toEqual(["child-a", "child-b"]);
    expect(columns[2]?.groups[0]?.sections.map((s) => s.id)).toEqual(["grandchild"]);

    const withSlot = withChildSlot(columns, ws, "01-doc#child-b");
    expect(withSlot[2]?.groups.some((g) => g.slot === "01-doc#child-b")).toBe(true);

    expect(columnNeighbor(ws, "01-doc#child-a", "down")).toBe("01-doc#child-b");
    expect(columnNeighbor(ws, "01-doc#child-b", "up")).toBe("01-doc#child-a");

    const lights = cardLights(ws, "01-doc#child-a");
    expect(lights.get("01-doc#root")).toBe("lineage");
    expect(lights.get("01-doc#child-a")).toBe("selected");
    expect(lights.get("01-doc#child-b")).toBe("near");
    expect(lights.get("01-doc#grandchild")).toBe("within");

    const targets = alignmentTargets(ws, "01-doc#child-a");
    expect(targets.get(0)).toEqual(["01-doc#root"]);
    expect(targets.get(1)).toEqual(["01-doc#child-a"]);
    expect(targets.get(2)).toEqual(["01-doc#grandchild"]);
  });
});

describe("sakuban artifacts", () => {
  function png(payload: string) {
    const bytes = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
    const uint = (n: number) => [n >>> 24, n >>> 16, n >>> 8, n];
    const chunk = (type: string, data: number[]) => [
      ...uint(data.length),
      ...bytes(type),
      ...data,
      ...uint(0),
    ];
    return Uint8Array.from([
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
      ...chunk("IHDR", [...uint(512), ...uint(320), 8, 6, 0, 0, 0]),
      ...chunk("tEXt", bytes("other\0test")),
      ...chunk("tEXt", bytes("application/vnd.excalidraw+json\0" + payload)),
      ...chunk("IEND", []),
    ]);
  }
  it("reads PNG headers and raw, UTF-8 and compressed scenes without interpreting compressed bytes", () => {
    const raw = '{"type":"excalidraw"}';
    const bytes = png(raw);
    expect(parsePngDimensions(bytes)).toEqual({ width: 512, height: 320 });
    expect(extractPngTextChunk(bytes, "other")).toBe("test");
    expect(extractExcalidrawPngEnvelope(bytes)).toEqual({ kind: "text", text: raw });
    expect(extractExcalidrawPngEnvelope(bytes.slice(0, -13))).toBeNull();
    expect(extractExcalidrawPngEnvelope(png("!"))).toBeNull();
    const encoded = String.fromCharCode(...new TextEncoder().encode("✨"));
    for (const compressed of [true, false]) {
      expect(
        extractExcalidrawPngEnvelope(
          png(JSON.stringify({ encoding: "bstring", compressed, encoded })),
        ),
      ).toEqual(
        compressed
          ? { kind: "deflate", data: new TextEncoder().encode("✨") }
          : { kind: "text", text: "✨" },
      );
    }
    bytes.fill(0, 16, 20);
    expect(parsePngDimensions(bytes)).toBeNull();
    bytes[0] = 0;
    expect(extractPngTextChunk(bytes, "other")).toBeNull();
  });
  it("summarizes bound text and edges independently of order and viewport", () => {
    const elements = [
      null,
      { type: "frame", name: "Cart" },
      { id: "a", type: "rectangle" },
      { type: "text", containerId: "a", text: "Buy" },
      { type: "text", id: "b", text: "Paid" },
      { type: "arrow", id: "c", startBinding: { elementId: "a" }, endBinding: { elementId: "b" } },
      { type: "text", containerId: "c", text: "OK" },
    ];
    const result = summarizeExcalidrawScene({ elements }, "Flow", "spec/a.png");
    expect(result.summaryText).toBe(
      "Diagram: Flow\nSource: spec/a.png\nFrames:\n- Cart\nNodes:\n- Buy\n- Paid\nConnections:\n- Buy -> Paid [OK]",
    );
    expect(result).toMatchObject({
      nodeCount: 2,
      edgeCount: 1,
      contextHash: hashText(result.summaryText),
    });
    expect(
      summarizeExcalidrawScene(
        {
          elements: [...elements.toReversed(), { type: "text", text: "Gone", isDeleted: true }],
          appState: { zoom: 2, scrollX: 90 },
        },
        "Flow",
        "spec/a.png",
      ),
    ).toEqual(result);
    expect(summarizeExcalidrawScene(null, "Flow", "a").summaryText).toContain("(empty diagram)");
  });
  it("canonicalizes JSON and collects declarative names", () => {
    const parsed = parseStatechartConfig(defaultStatechartTemplate("checkout"));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.actions).toEqual(["startLoading"]);
    expect(parsed.guards).toEqual(["canStart"]);
    expect(
      parseStatechartConfig(
        JSON.stringify(Object.fromEntries(Object.entries(parsed.config).reverse())),
      ),
    ).toMatchObject({ contextHash: parsed.contextHash });
    expect(parseStatechartConfig('{"states":{}}', "checkout")).toMatchObject({
      config: { id: "checkout" },
      diagnostics: [{ severity: "error" }],
    });
  });
  it.each([
    "!",
    "[]",
    '{"context":{"__proto__":{}}}',
    '{"constructor":1}',
    '{"meta":{"prototype":0}}',
    '{"always":{"guard":{"type":"fn"}}}',
    '{"states":{"a":{"entry":[1]}}}',
    '{"after":{"10":{"actions":[{}]}}}',
  ])("rejects invalid config %s", (input) => {
    expect(parseStatechartConfig(input).ok).toBe(false);
  });
  it("resolves nested, sibling and absolute targets and diagnoses unreachable states", () => {
    const parsed = parseStatechartConfig(
      JSON.stringify({
        id: "m",
        initial: "a",
        states: {
          a: {
            initial: "x",
            on: { NEXT: ".y" },
            states: { x: { always: "y" }, y: { after: { 10: "#m.b" } } },
          },
          b: { on: { FAIL: "missing" } },
          c: {},
        },
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.diagnostics.map((d) => d.message)).toEqual([
      "Unknown transition target: missing",
      "Unreachable state: c",
    ]);
    expect(parseStatechartConfig('{"initial":"oops","states":{"a":{}}}')).toMatchObject({
      diagnostics: expect.arrayContaining([expect.objectContaining({ severity: "error" })]),
    });
  });
  it("indexes only event transitions in the full Mermaid arrow order", () => {
    const { source, edges } = buildStatechartMermaid({
      id: "m",
      initial: "work",
      states: {
        work: {
          type: "parallel",
          states: {
            left: {
              type: "compound",
              initial: "idle",
              states: {
                idle: {
                  on: {
                    "GO!": [
                      { actions: "log", guard: "shouldLog" },
                      { target: "done", guard: "ready" },
                      { target: "done" },
                    ],
                  },
                  after: { 100: "done" },
                  always: "done",
                },
                done: { type: "final" },
              },
            },
            right: { on: { always: "right" } },
          },
        },
      },
    });
    expect(edges).toStrictEqual([
      {
        edgeIndex: 3,
        sourcePath: "work.left.idle",
        event: "GO!",
        transitionIndex: 1,
        guard: "ready",
        label: "GO [ready]",
      },
      {
        edgeIndex: 4,
        sourcePath: "work.left.idle",
        event: "GO!",
        transitionIndex: 2,
        guard: undefined,
        label: "GO",
      },
      {
        edgeIndex: 7,
        sourcePath: "work.right",
        event: "always",
        transitionIndex: 0,
        guard: undefined,
        label: "always",
      },
    ]);
    const arrows = source.split("\n").filter((line) => line.includes("-->"));
    for (const edge of edges) expect(arrows[edge.edgeIndex]).toContain(" : " + edge.label);
  });
  it("renders nested parallel regions, final states and active classes safely", () => {
    const chart = statechartToMermaid(
      {
        id: "m",
        initial: "work",
        states: {
          work: {
            type: "parallel",
            states: {
              left: {
                initial: "a",
                states: {
                  a: {
                    on: {
                      "GO <script> http: url( %%{ @{ --- @import": {
                        target: "done",
                        guard: "ready",
                      },
                    },
                  },
                  done: { type: "final" },
                },
              },
              "<script>url(http:": {},
            },
          },
        },
      },
      new Set(["work.left.a"]),
    );
    expect(chart).toContain('state "left" as');
    expect(chart).toContain("\n    --\n");
    expect(chart).toContain("--> [*]");
    expect(chart).toContain("[ready]");
    expect(chart).toMatch(/class s\d+ active/);
    expect(chart).not.toMatch(/<script>|url\s*\(|http:|%%\s*\{|@\s*\{|---|@import/i);
  });
  const diagram: SpecArtifactDescriptor = {
    kind: "diagram",
    path: "diagrams/checkout.excalidraw.png",
    name: "Checkout flow",
    hash: "disk",
    contextHash: "semantic",
    sizeBytes: 1,
    mtimeMs: 1,
    summaryText: "Flow",
  };
  const machine: SpecArtifactDescriptor = {
    ...diagram,
    kind: "statechart",
    path: "statecharts/checkout.machine.json",
    name: "Checkout",
    summaryText: "{}",
  };
  const files = [
    {
      path: "run.md",
      hash: "a",
      mtimeMs: 1,
      content:
        "# Run\n[[diagram:checkout|Checkout flow]] [[statechart:checkout|Checkout]] [[diagrams/checkout.excalidraw.png]] [[statecharts/checkout.machine.json]] [[diagram:missing]] [[DIAGRAM:checkout-flow]]",
    },
  ];
  it("resolves typed aliases and paths, including ambiguous names", () => {
    const ws = buildWorkspace(files, undefined, [diagram, machine]);
    const links = ws.sections[0]!.links;
    expect(links[0]).toEqual({
      chapter: "diagram:checkout",
      label: "Checkout flow",
      sectionId: null,
    });
    expect(links.map((link) => resolveLink(ws, "run", link).kind)).toEqual([
      "diagram",
      "statechart",
      "diagram",
      "statechart",
      "broken",
      "diagram",
    ]);
    const duplicate = buildWorkspace(files, ws, [
      diagram,
      { ...diagram, path: "diagrams/other/checkout.png" },
    ]);
    expect(resolveLink(duplicate, "run", links[0]!).kind).toBe("ambiguous");
    expect(diagramNameFromPath("diagrams/payment-flow.excalidraw.png")).toBe("Payment Flow");
    expect(statechartNameFromPath(machine.path)).toBe("Checkout");
  });
  it("links artifacts by short name only when that leads to them alone", () => {
    const at = (path: string) => ({ ...diagram, path, name: diagramNameFromPath(path) });
    const top = at("diagrams/checkout.excalidraw.png");
    const nested = at("diagrams/sub/flow.excalidraw.png");
    const unique = buildWorkspace([], undefined, [top, nested, machine]);
    expect(artifactWikilinkTarget(unique, top)).toBe("diagram:checkout");
    expect(artifactWikilinkTarget(unique, machine)).toBe("statechart:checkout");
    expect(artifactWikilinkTarget(unique, nested)).toBe(nested.path);

    const colliding = [
      top,
      at("diagrams/sub/checkout.png"),
      at("checkout.png"),
      at("diagrams/a.png"),
      at("diagrams/A.png"),
    ];
    const ws = buildWorkspace([], undefined, colliding);
    for (const artifact of colliding) {
      const target = artifactWikilinkTarget(ws, artifact);
      expect(target).toBe(artifact.path);
      expect(resolveLink(ws, "", { chapter: target, sectionId: null, label: null })).toMatchObject({
        kind: "diagram",
        path: artifact.path,
      });
    }
  });
  it("round trips distinct artifact references and ignores raw changes in revisions", () => {
    const ws = buildWorkspace(files, undefined, [machine, diagram]);
    const compile = (workspace: typeof ws) =>
      compileContext(workspace, "run#run", "slice", { specDir: "docs/design" })!;
    const run = compile(ws);
    expect(run.referencedDiagramPaths).toEqual([diagram.path]);
    expect(run.referencedStatechartPaths).toEqual([machine.path]);
    expect(run.text).toContain('<diagram path="docs/design/diagrams/checkout.excalidraw.png"');
    const parsed = parseCompiledContextPrompt(run.text)!;
    const changes = (workspace: typeof ws) =>
      diffCompiledContextBlocks(parsed.blocks, workspace, "run#run", "slice").changes;
    expect(changes(ws)).toEqual([]);
    const nested = buildWorkspace(files, ws, [
      machine,
      { ...diagram, path: "diagrams/team/diagrams/checkout.png" },
    ]);
    const nestedRun = compile(nested);
    expect(
      diffCompiledContextBlocks(
        parseCompiledContextPrompt(nestedRun.text)!.blocks,
        nested,
        "run#run",
        "slice",
      ).changes,
    ).toEqual([]);
    expect(
      compile(buildWorkspace(files, ws, [machine, { ...diagram, hash: "new" }])).revision,
    ).toBe(run.revision);
    const changed = buildWorkspace(files, ws, [machine, { ...diagram, contextHash: "new" }]);
    expect(compile(changed).revision).not.toBe(run.revision);
    expect(changes(changed)).toMatchObject([{ ref: "diagram:" + diagram.path }]);
    expect(
      changes(
        buildWorkspace(files, ws, [
          diagram,
          { ...machine, summaryText: "changed", contextHash: "changed" },
        ]),
      ),
    ).toMatchObject([{ ref: "statechart:" + machine.path }]);
  });
});
