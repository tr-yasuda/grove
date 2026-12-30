// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { GradleCatalogResult } from "../../../src/modules/gradleCatalog/navigation.ts";
import { deferred } from "../../../test/deferred.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { useGradleCatalog } from "./GradleCatalog.tsx";

const title = "Gradle カタログを探す";
const focus = vi.fn();
const pane = {
  getPosition: () => ({ lineNumber: 1, column: 20 }),
  getDomNode: () => null,
  focus,
} as unknown as editor.IStandaloneCodeEditor;
const libraryLocation = {
  session: "first",
  path: "gradle/libs.versions.toml",
  line: 4,
  column: 1,
};
const versionLocation = { ...libraryLocation, line: 2 };
const result: GradleCatalogResult = {
  kind: "found",
  section: "libraries",
  declaration: { key: "http-client", location: libraryLocation },
  version: { kind: "found", key: "http-base", location: versionLocation },
};
const search = () => screen.getByRole("button", { name: title });
const region = () => screen.getByRole("region", { name: title });

function Editor({
  session = "first",
  dirty = false,
  open = async () => false,
}: {
  session?: string;
  dirty?: boolean;
  open?: OpenEditorLocation;
}) {
  const gradle = useGradleCatalog(
    session,
    "build.gradle",
    "implementation libs.http.client",
    true,
    dirty,
    useRef(pane),
    open,
  );
  return (
    <>
      {gradle.toolbar}
      {gradle.panel}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("別セッションへ移った後に古い検索の候補を表示しない", async () => {
  const response = deferred<GradleCatalogResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce({
      kind: "found",
      section: "libraries",
      declaration: {
        key: "other",
        location: { ...libraryLocation, session: "second" },
      },
      version: { kind: "missing", key: "other-base" },
    });
  vi.stubGlobal("grove", { invoke });
  const view = render(<Editor />);
  fireEvent.click(search());
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  view.rerender(<Editor session="second" />);
  await act(async () => response.resolve(result));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(search());
  const other = await within(region()).findByRole("button", {
    name: /ライブラリ宣言を開く other/,
  });
  expect(
    within(region()).queryByRole("button", { name: /版キーの宣言を開く/ }),
  ).toBeNull();
  expect(within(region()).getByText("版キーの宣言がありません。")).toBeTruthy();
  expect(document.activeElement).toBe(other);
});

test("版キーを選べる。変換中の Escape では閉じず、通常の Escape で編集に戻る", async () => {
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(result) });
  const open = vi
    .fn<OpenEditorLocation>()
    .mockImplementation(async (_location, _excerpt, _signal, report) => {
      report?.("移動先が変わりました。");
      return false;
    });
  const view = render(<Editor open={open} />);
  fireEvent.click(search());
  const version = await within(region()).findByRole("button", {
    name: /版キーの宣言を開く http-base/,
  });
  fireEvent.click(version);
  expect(open).toHaveBeenCalledWith(
    versionLocation,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(within(region()).getByRole("alert").textContent).toBe(
    "移動先が変わりました。",
  );
  fireEvent.keyDown(version, { key: "Escape", isComposing: true });
  expect(region()).toBeTruthy();
  fireEvent.keyDown(version, { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(focus).toHaveBeenCalledOnce();
  view.rerender(<Editor open={open} dirty />);
  expect((search() as HTMLButtonElement).disabled).toBe(true);
});

test("カタログの読込が失敗したら理由と相対パスを表示する", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("読込失敗"))
    .mockResolvedValueOnce({
      kind: "invalidCatalog",
      path: "gradle/libs.versions.toml",
    });
  vi.stubGlobal("grove", { invoke });
  render(<Editor />);
  fireEvent.click(search());
  await screen.findByText("ビルドスクリプトかカタログを読み込めませんでした。");
  fireEvent.click(within(region()).getByRole("button", { name: "閉じる" }));
  fireEvent.click(search());
  const path = await within(region()).findByText("gradle/libs.versions.toml");
  expect(path.parentElement?.textContent).toContain(
    "カタログの TOML を解析できませんでした。",
  );
});

test("表示済みの宣言が開けなければ現在の画面に理由を表示する", async () => {
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(result) });
  const open = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error("移動失敗"))
    .mockResolvedValueOnce(true);
  render(<Editor open={open} />);
  fireEvent.click(search());
  const library = await within(region()).findByRole("button", {
    name: /ライブラリ宣言を開く http-client/,
  });
  fireEvent.click(library);
  expect((await within(region()).findByRole("alert")).textContent).toBe(
    "カタログの宣言行を確認できませんでした。",
  );
  await act(async () => fireEvent.click(library));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});
