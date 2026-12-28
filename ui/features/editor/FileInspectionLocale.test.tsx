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
