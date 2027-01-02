import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { isMacPlatform } from "~/lib/utils";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { StatechartCodeEditor } from "./SakubanStatechartsView";

function findEditableContent(): HTMLElement | null {
  return (
    [...document.querySelectorAll("diffs-container")]
      .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
      .find((content) => content != null) ?? null
  );
}

function Harness({
  cacheScope,
  path,
  initialValue,
  readOnly,
  onValueChange,
}: {
  readonly cacheScope: string;
  readonly path: string;
  readonly initialValue: string;
  readonly readOnly: boolean;
  readonly onValueChange: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <DiffWorkerPoolProvider>
      <div style={{ display: "flex", flexDirection: "column", height: "320px" }}>
        <StatechartCodeEditor
          cacheScope={cacheScope}
          path={path}
          value={value}
          readOnly={readOnly}
          onChange={(next) => {
            setValue(next);
            onValueChange(next);
          }}
        />
      </div>
    </DiffWorkerPoolProvider>
  );
}

describe("StatechartCodeEditor", () => {
  it("preserves unsaved edits across a readOnly detach and reattach cycle", async () => {
    await getSyntaxHighlighterPromise("json");
    const changes: string[] = [];
    const initial = '{"id":"a"}';

    await using screen = await render(
      <Harness
        cacheScope="env1:proj1:spec"
        path="statecharts/flow.machine.json"
        initialValue={initial}
        readOnly={false}
        onValueChange={(next) => changes.push(next)}
      />,
    );

    const editable = await vi.waitFor(() => {
      const element = findEditableContent();
      expect(element?.getAttribute("contenteditable")).toBe("true");
      return element!;
    });

    await userEvent.click(editable);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}{ArrowUp}{/Meta}" : "{Control>}{Home}{/Control}",
    );
    await userEvent.keyboard("AB");

    await vi.waitFor(() => {
      expect(changes.at(-1)).toBe(`AB${initial}`);
    });

    // Simulate transient readOnly (e.g. failed delete or permission drop), then re-enable editing.
    await screen.rerender(
      <Harness
        cacheScope="env1:proj1:spec"
        path="statecharts/flow.machine.json"
        initialValue={initial}
        readOnly={true}
        onValueChange={(next) => changes.push(next)}
      />,
    );

    await vi.waitFor(() => {
      const element = findEditableContent();
      expect(element?.getAttribute("contenteditable")).not.toBe("true");
      expect(element?.textContent).toContain(`AB${initial}`);
    });

    await screen.rerender(
      <Harness
        cacheScope="env1:proj1:spec"
        path="statecharts/flow.machine.json"
        initialValue={initial}
        readOnly={false}
        onValueChange={(next) => changes.push(next)}
      />,
    );

    const reattached = await vi.waitFor(() => {
      const element = findEditableContent();
      expect(element?.getAttribute("contenteditable")).toBe("true");
      expect(element?.textContent).toContain(`AB${initial}`);
      return element!;
    });

    await userEvent.click(reattached);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}{ArrowUp}{/Meta}" : "{Control>}{Home}{/Control}",
    );
    await userEvent.keyboard("Z");

    await vi.waitFor(() => {
      expect(changes.at(-1)).toBe(`ZAB${initial}`);
    });
  });

  it("does not display stale worker cache when reopening a same-length modified file", async () => {
    await getSyntaxHighlighterPromise("json");
    const first = '{"id":"alpha"}';
    const second = '{"id":"bravo"}';
    expect(first.length).toBe(second.length);

    {
      await using _firstMount = await render(
        <Harness
          cacheScope="env1:proj1:spec"
          path="statecharts/reopen.machine.json"
          initialValue={first}
          readOnly={false}
          onValueChange={() => {}}
        />,
      );
      await vi.waitFor(() => {
        expect(findEditableContent()?.textContent).toContain("alpha");
      });
    }

    await using _secondMount = await render(
      <Harness
        cacheScope="env1:proj1:spec"
        path="statecharts/reopen.machine.json"
        initialValue={second}
        readOnly={false}
        onValueChange={() => {}}
      />,
    );
    await vi.waitFor(() => {
      const text = findEditableContent()?.textContent ?? "";
      expect(text).toContain("bravo");
      expect(text).not.toContain("alpha");
    });
  });

  it("loads mixed CRLF/LF files cleanly and restores original line endings on undo", async () => {
    await getSyntaxHighlighterPromise("json");
    const mixed = '{\r\n  "id": "mixed"\n}';
    const changes: string[] = [];

    await using _screen = await render(
      <Harness
        cacheScope="env1:proj1:spec"
        path="statecharts/mixed.machine.json"
        initialValue={mixed}
        readOnly={false}
        onValueChange={(next) => changes.push(next)}
      />,
    );

    const editable = await vi.waitFor(() => {
      const element = findEditableContent();
      expect(element?.getAttribute("contenteditable")).toBe("true");
      return element!;
    });

    expect(changes).toEqual([]);

    await userEvent.click(editable);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}{ArrowUp}{/Meta}" : "{Control>}{Home}{/Control}",
    );
    await userEvent.keyboard("X");
    await vi.waitFor(() => {
      expect(changes.length).toBeGreaterThan(0);
    });

    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    await vi.waitFor(() => {
      expect(changes.at(-1)).toBe(mixed);
    });
  });
});
