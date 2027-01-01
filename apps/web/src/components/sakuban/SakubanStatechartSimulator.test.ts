import type { DeclarativeStatechart } from "@t3tools/shared/sakuban";
import { describe, expect, it } from "vite-plus/test";
import { initialTransition } from "xstate";

import { buildSimulationMachine, stepSimulationSnapshot } from "./SakubanStatechartSimulator";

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
});
