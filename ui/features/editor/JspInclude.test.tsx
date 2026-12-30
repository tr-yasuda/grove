// @vitest-environment jsdom
import { createHash } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, expect, test, vi } from "vitest";
import type { JspIncludeResult } from "../../../src/modules/jsp/includeNavigation.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({
  getDraft: async () => undefined,
  putDraft: async () => false,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("IME 変換中は JSP の検索を閉じず、セッション変更で保留中の検索を取り消す", async () => {
  const pending = deferred<JspIncludeResult>();
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) =>
    method === "jspInclude" ? pending.promise : undefined,
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  stubMonacoEnvironment();
  const title = "JSP のインクルード先を探す";
  const source = '<%@ include file="header.jspf" %>';
  const path = "src/main/webapp/index.jsp";
  const originVersion = createHash("sha256").update(source).digest("hex");
  function file(session: string) {
    return (
      <SnippetLibrary>
        <FileEditor
          key={session}
          session={session}
          path={path}
          after={source}
          onSave={async () => {}}
          openLocation={async () => false}
          structureTreeOpen={false}
          setStructureTreeOpen={() => {}}
        />
      </SnippetLibrary>
    );
  }

  const view = render(file("注文"));
  await screen.findByText("保存済み");
  editor.getEditors()[0].setPosition({ lineNumber: 1, column: 20 });
  fireEvent.click(screen.getByRole("button", { name: title }));
  const region = screen.getByRole("region", { name: title });
  expect(within(region).getByRole("status").textContent).toContain(
    "インクルード先を探しています",
  );
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "jspInclude",
      "注文",
      path,
      originVersion,
      1,
      20,
      expect.any(String),
    ),
  );
  const requestId = invoke.mock.calls
    .find(([method]) => method === "jspInclude")
    ?.at(-1);
  fireEvent.keyDown(region, { key: "Escape", isComposing: true });
  expect(screen.queryByRole("region", { name: title })).toBe(region);
  view.rerender(file("別注文"));
  expect(invoke).toHaveBeenCalledWith("cancelJspInclude", "注文", requestId);
  pending.resolve({
    kind: "found",
    path: "src/main/webapp/header.jspf",
    version: "1".repeat(64),
    configVersion: null,
  });
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
});
