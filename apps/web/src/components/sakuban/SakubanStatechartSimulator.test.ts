import { buildStatechartMermaid, type DeclarativeStatechart } from "@t3tools/shared/sakuban";
import { describe, expect, it } from "vite-plus/test";
import { initialTransition } from "xstate";

import {
  buildSimulationMachine,
  classifySimulationEdges,
  stepSimulationSnapshot,
} from "./SakubanStatechartSimulator";

describe("SakubanStatechartSimulator transition helpers", () => {
  it("preserves shallow history when rebuilding the machine between events and guard toggles", () => {
    const config: DeclarativeStatechart = {
      id: "player",
      initial: "on",
      states: {
        on: {
          initial: "a",
          on: { OFF: "off" },
          states: {
            a: { on: { NEXT: "b" } },
            b: {},
            h: { type: "history" },
          },
        },
        off: {
          on: {
            ON: { target: "on.h", guard: "canResume" },
          },
        },
      },
    };

    const m0 = buildSimulationMachine(config, ["canResume"], [], { canResume: true });
    const [s0] = initialTransition(m0);

    // Rebuild the machine on every step, mirroring component re-renders and guard toggles.
    const { nextSnapshot: s1 } = stepSimulationSnapshot(
      buildSimulationMachine(config, ["canResume"], [], { canResume: true }),
      s0,
      "NEXT",
    );
    expect(s1.value).toEqual({ on: "b" });

    const { nextSnapshot: s2 } = stepSimulationSnapshot(
      buildSimulationMachine(config, ["canResume"], [], { canResume: true }),
      s1,
      "OFF",
    );
    expect(s2.value).toBe("off");

    // Disabled guard blocks transition.
    const { nextSnapshot: sBlocked } = stepSimulationSnapshot(
      buildSimulationMachine(config, ["canResume"], [], { canResume: false }),
      s2,
      "ON",
    );
    expect(sBlocked.value).toBe("off");

    // Re-enabled guard resumes remembered child `on.b`, not initial `on.a`.
    const { nextSnapshot: sResumed } = stepSimulationSnapshot(
      buildSimulationMachine(config, ["canResume"], [], { canResume: true }),
      sBlocked,
      "ON",
    );
    expect(sResumed.value).toEqual({ on: "b" });
  });

  it("preserves deep history across rebuilt machines", () => {
    const config: DeclarativeStatechart = {
      id: "workflow",
      initial: "run",
      states: {
        run: {
          initial: "a",
          on: { PAUSE: "paused" },
          states: {
            a: { on: { NEXT: "b" } },
            b: {
              initial: "b1",
              states: {
                b1: { on: { NEXT: "b2" } },
                b2: {},
              },
            },
            h: { type: "history", history: "deep" },
          },
        },
        paused: {
          on: { RESUME: "run.h" },
        },
      },
    };

    const [s0] = initialTransition(buildSimulationMachine(config, [], [], {}));
    const { nextSnapshot: s1 } = stepSimulationSnapshot(
      buildSimulationMachine(config, [], [], {}),
      s0,
      "NEXT",
    );
    const { nextSnapshot: s2 } = stepSimulationSnapshot(
      buildSimulationMachine(config, [], [], {}),
      s1,
      "NEXT",
    );
    expect(s2.value).toEqual({ run: { b: "b2" } });

    const { nextSnapshot: sPaused } = stepSimulationSnapshot(
      buildSimulationMachine(config, [], [], {}),
      s2,
      "PAUSE",
    );
    expect(sPaused.value).toBe("paused");

    const { nextSnapshot: sResumed } = stepSimulationSnapshot(
      buildSimulationMachine(config, [], [], {}),
      sPaused,
      "RESUME",
    );
    expect(sResumed.value).toEqual({ run: { b: "b2" } });
  });

  it("stops eventless always cycles instead of hanging", () => {
    const cyclic: DeclarativeStatechart = {
      id: "cycle",
      initial: "a",
      states: {
        a: { always: "b" },
        b: { always: "a" },
      },
    };

    const machine = buildSimulationMachine(cyclic, [], [], {});
    const [snapshot] = initialTransition(machine);
    expect(snapshot.status).toBe("error");
  });

  it("enables only the first matching guarded alternative and marks shadowed branches inactive", () => {
    const config: DeclarativeStatechart = {
      id: "guarded-order",
      initial: "a",
      states: {
        a: {
          on: {
            GO: [
              { target: "ok", guard: "isOk" },
              { target: "bad", guard: "isBad" },
              { target: "fallback" },
            ],
          },
        },
        ok: {},
        bad: {},
        fallback: {},
      },
    };
    const { edges } = buildStatechartMermaid(config);
    const classify = (guardValues: Record<string, boolean>) => {
      const machine = buildSimulationMachine(config, ["isOk", "isBad"], [], guardValues);
      const [snapshot] = initialTransition(machine);
      const statuses = classifySimulationEdges(machine, snapshot, edges, guardValues);
      return edges.map((edge) => ({
        label: edge.label,
        status: statuses.get(edge.edgeIndex),
      }));
    };

    expect(classify({ isOk: true, isBad: true })).toEqual([
      { label: "GO [isOk]", status: "enabled" },
      { label: "GO [isBad]", status: "inactive" },
      { label: "GO", status: "inactive" },
    ]);

    expect(classify({ isOk: true, isBad: false })).toEqual([
      { label: "GO [isOk]", status: "enabled" },
      { label: "GO [isBad]", status: "inactive" },
      { label: "GO", status: "inactive" },
    ]);

    expect(classify({ isOk: false, isBad: true })).toEqual([
      { label: "GO [isOk]", status: "blocked" },
      { label: "GO [isBad]", status: "enabled" },
      { label: "GO", status: "inactive" },
    ]);

    expect(classify({ isOk: false, isBad: false })).toEqual([
      { label: "GO [isOk]", status: "blocked" },
      { label: "GO [isBad]", status: "blocked" },
      { label: "GO", status: "enabled" },
    ]);
  });

  it("respects child-over-parent priority and falls back to parent when child guard fails", () => {
    const config: DeclarativeStatechart = {
      id: "hierarchy",
      initial: "active",
      states: {
        idle: {},
        active: {
          initial: "editing",
          on: { CANCEL: "idle" },
          states: {
            editing: {
              on: { CANCEL: { target: "viewing", guard: "canCancelEdit" } },
            },
            viewing: {},
          },
        },
      },
    };
    const { edges } = buildStatechartMermaid(config);
    const classify = (canCancelEdit: boolean) => {
      const guardValues = { canCancelEdit };
      const machine = buildSimulationMachine(config, ["canCancelEdit"], [], guardValues);
      const [snapshot] = initialTransition(machine);
      const statuses = classifySimulationEdges(machine, snapshot, edges, guardValues);
      return edges.map((edge) => ({
        sourcePath: edge.sourcePath,
        label: edge.label,
        status: statuses.get(edge.edgeIndex),
      }));
    };

    expect(classify(true)).toEqual([
      { sourcePath: "active", label: "CANCEL", status: "inactive" },
      { sourcePath: "active.editing", label: "CANCEL [canCancelEdit]", status: "enabled" },
    ]);

    expect(classify(false)).toEqual([
      { sourcePath: "active", label: "CANCEL", status: "enabled" },
      { sourcePath: "active.editing", label: "CANCEL [canCancelEdit]", status: "blocked" },
    ]);
  });

  it("enables orthogonal parallel transitions and respects leading targetless guards", () => {
    const config: DeclarativeStatechart = {
      id: "parallel-and-targetless",
      initial: "work",
      states: {
        done: {},
        work: {
          type: "parallel",
          on: { PING: "done" },
          states: {
            a: {
              initial: "a1",
              states: {
                a1: {
                  on: {
                    PING: "a2",
                    STEP: [{ actions: "noop", guard: "intercept" }, { target: "a2" }],
                  },
                },
                a2: {},
              },
            },
            b: {
              initial: "b1",
              states: {
                b1: { on: { PING: "b2" } },
                b2: {},
              },
            },
          },
        },
      },
    };
    const { edges } = buildStatechartMermaid(config);
    const classify = (intercept: boolean) => {
      const guardValues = { intercept };
      const machine = buildSimulationMachine(config, ["intercept"], ["noop"], guardValues);
      const [snapshot] = initialTransition(machine);
      const statuses = classifySimulationEdges(machine, snapshot, edges, guardValues);
      return edges.map((edge) => ({
        sourcePath: edge.sourcePath,
        event: edge.event,
        status: statuses.get(edge.edgeIndex),
      }));
    };

    expect(classify(true)).toEqual([
      { sourcePath: "work", event: "PING", status: "inactive" },
      { sourcePath: "work.a.a1", event: "PING", status: "enabled" },
      { sourcePath: "work.a.a1", event: "STEP", status: "inactive" },
      { sourcePath: "work.b.b1", event: "PING", status: "enabled" },
    ]);

    expect(classify(false)).toEqual([
      { sourcePath: "work", event: "PING", status: "inactive" },
      { sourcePath: "work.a.a1", event: "PING", status: "enabled" },
      { sourcePath: "work.a.a1", event: "STEP", status: "enabled" },
      { sourcePath: "work.b.b1", event: "PING", status: "enabled" },
    ]);
  });

  it("excludes parallel transitions preempted by SCXML conflict resolution", () => {
    const exitFirst: DeclarativeStatechart = {
      id: "parExitFirst",
      initial: "work",
      states: {
        outside: {},
        work: {
          type: "parallel",
          states: {
            a: {
              initial: "a1",
              states: {
                a1: { on: { GO: { target: "#parExitFirst.outside", guard: "canExit" } } },
                a2: {},
              },
            },
            b: {
              initial: "b1",
              on: { GO: { target: "#parExitFirst.outside", guard: "parentGuard" } },
              states: {
                b1: {
                  on: {
                    GO: [{ target: "b2" }, { target: "b2", guard: "fallbackGuard" }],
                  },
                },
                b2: {},
              },
            },
          },
        },
      },
    };
    const exitFirstMermaid = buildStatechartMermaid(exitFirst);
    const runExitFirst = (canExit: boolean) => {
      const guardValues = { canExit, parentGuard: false, fallbackGuard: false };
      const machine = buildSimulationMachine(
        exitFirst,
        ["canExit", "parentGuard", "fallbackGuard"],
        [],
        guardValues,
      );
      const [snapshot] = initialTransition(machine);
      const statuses = classifySimulationEdges(
        machine,
        snapshot,
        exitFirstMermaid.edges,
        guardValues,
      );
      const { nextSnapshot } = stepSimulationSnapshot(machine, snapshot, "GO");
      return {
        nextValue: nextSnapshot.value,
        edges: exitFirstMermaid.edges.map((edge) => ({
          sourcePath: edge.sourcePath,
          label: edge.label,
          status: statuses.get(edge.edgeIndex),
        })),
      };
    };

    expect(runExitFirst(true)).toEqual({
      nextValue: "outside",
      edges: [
        { sourcePath: "work.a.a1", label: "GO [canExit]", status: "enabled" },
        { sourcePath: "work.b", label: "GO [parentGuard]", status: "inactive" },
        { sourcePath: "work.b.b1", label: "GO", status: "inactive" },
        { sourcePath: "work.b.b1", label: "GO [fallbackGuard]", status: "inactive" },
      ],
    });

    expect(runExitFirst(false)).toEqual({
      nextValue: { work: { a: "a1", b: "b2" } },
      edges: [
        { sourcePath: "work.a.a1", label: "GO [canExit]", status: "blocked" },
        { sourcePath: "work.b", label: "GO [parentGuard]", status: "inactive" },
        { sourcePath: "work.b.b1", label: "GO", status: "enabled" },
        { sourcePath: "work.b.b1", label: "GO [fallbackGuard]", status: "inactive" },
      ],
    });

    const localFirst: DeclarativeStatechart = {
      id: "parLocalFirst",
      initial: "work",
      states: {
        outside: {},
        work: {
          type: "parallel",
          states: {
            a: {
              initial: "a1",
              states: {
                a1: { on: { GO: "a2" } },
                a2: {},
              },
            },
            b: {
              initial: "b1",
              states: {
                b1: { on: { GO: "#parLocalFirst.outside" } },
                b2: {},
              },
            },
          },
        },
      },
    };
    const localFirstMermaid = buildStatechartMermaid(localFirst);
    const localMachine = buildSimulationMachine(localFirst, [], [], {});
    const [localSnap] = initialTransition(localMachine);
    const localStatuses = classifySimulationEdges(
      localMachine,
      localSnap,
      localFirstMermaid.edges,
      {},
    );
    const { nextSnapshot: localNext } = stepSimulationSnapshot(localMachine, localSnap, "GO");

    expect(localNext.value).toEqual({ work: { a: "a2", b: "b1" } });
    expect(
      localFirstMermaid.edges.map((edge) => ({
        sourcePath: edge.sourcePath,
        status: localStatuses.get(edge.edgeIndex),
      })),
    ).toEqual([
      { sourcePath: "work.a.a1", status: "enabled" },
      { sourcePath: "work.b.b1", status: "inactive" },
    ]);
  });
});
