// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.hoisted(() => localStorage.setItem("grove.locale", "en"));
vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("英語で Java の型検査を開くと英語の診断を要求し、検査範囲を表示する", async () => {
  stubMonacoEnvironment();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  const text = "class Report { Missing item; }";
  const issue = { line: 1, column: 16, message: "cannot find symbol" };
  const invoke = vi.fn(async (operation: string) =>
    operation === "diagnose" ? [issue] : {},
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  render(
    <SnippetLibrary>
      <FileEditor
        session="workspace"
        path="src/Report.java"
        after={text}
        onSave={async () => {}}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  await screen.findByText("Saved");
  fireEvent.click(screen.getByRole("button", { name: "Check types" }));
  expect(invoke).toHaveBeenCalledWith("diagnose", text, {
    fileName: "Report.java",
    locale: "en",
    mode: "types",
  });
  const problems = within(screen.getByRole("region", { name: "Problems" }));
  expect(await problems.findByText(/This file and the JDK only/)).toBeTruthy();
  expect(
    await problems.findByRole("button", { name: /1:16.*cannot find symbol/ }),
  ).toBeTruthy();
});

it("英語で Markdown の配置を切り替え、狭いときの案内を読める", async () => {
  stubMonacoEnvironment();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke: async () => ({}), on: () => () => {} });
  const { container } = render(
    <SnippetLibrary>
      <FileEditor
        session="workspace"
        path="notes.md"
        after="# Notes"
        onSave={async () => {}}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  await screen.findByText("Saved");
  const layout = container.querySelector(".gc-markdown-editor-layout");
  if (!layout) throw Error("原稿を表示できませんでした。");
  const measureWidth = vi
    .spyOn(layout, "clientWidth", "get")
    .mockReturnValue(900);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Side by side" }));
  expect(screen.getByRole("button", { name: "Stack vertically" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  measureWidth.mockReturnValue(420);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("heading", { name: "Notes" });
  const toggle = screen.getByRole("button", {
    name: "Side by side",
    description: "Widen the editor.",
  });
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
});
