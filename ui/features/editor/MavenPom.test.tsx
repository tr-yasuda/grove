// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { useMavenPom } from "./MavenPom.tsx";

const title = "Maven の宣言を探す";
const location = { session: "first", path: "base/pom.xml", line: 5, column: 7 };
const profile = { ...location, line: 12 };
const result = {
  kind: "found",
  declarations: [
    { kind: "property", name: "lib.version", location },
    { kind: "profile", profile: "dev", name: "lib.version", location: profile },
  ],
  boundary: "parentDisabled",
};
const focus = vi.fn();
const pane = {
  getPosition: () => ({ lineNumber: 6, column: 15 }),
  getDomNode: () => document.querySelector("main"),
  focus,
} as unknown as editor.IStandaloneCodeEditor;

function Editor({
  session = "first",
  dirty = false,
  open = async () => false,
}: {
  session?: string;
  dirty?: boolean;
  open?: OpenEditorLocation;
}) {
  const maven = useMavenPom(
    session,
    "app/pom.xml",
    "<project/>",
    true,
    dirty,
    useRef(pane),
    open,
  );
  return (
    <main>
      {maven.toolbar}
      {maven.panel}
    </main>
  );
}
const search = () => screen.getByRole("button", { name: title });
const panel = () => screen.queryByRole("region", { name: title });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("検索中に別のセッションで同じパスを開いても、以前の候補を表示しない", async () => {
  const pending = deferred<typeof result>();
  const invoke = vi.fn().mockReturnValueOnce(pending.promise);
  vi.stubGlobal("grove", { invoke });
  const view = render(<Editor />);
  fireEvent.click(search());
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(panel()?.getAttribute("aria-busy")).toBe("true");
  view.rerender(<Editor session="second" />);
  await act(async () => pending.resolve(result));
  expect(panel()).toBeNull();
});

test("プロファイルの宣言を選んでから閉じると移動を取り消し、遅れて届くエラーを表示しない", async () => {
  const pending = deferred<void>();
  const open = vi.fn<OpenEditorLocation>().mockImplementation(async () => {
    await pending.promise;
    throw Error("stale");
  });
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(result) });
  render(<Editor open={open} />);
  fireEvent.click(search());
  const button = await screen.findByRole("button", {
    name: /profile 内の宣言を開く dev lib\.version/,
  });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /プロパティ宣言を開く/ }),
  );
  fireEvent.click(button);
  expect(button.textContent).toContain("base/pom.xml:12:7");
  const [target, , signal] = open.mock.calls[0];
  expect(target).toEqual(profile);
  fireEvent.keyDown(button, { key: "Escape", isComposing: true });
  expect(signal?.aborted).toBe(false);
  fireEvent.keyDown(button, { key: "Escape" });
  expect(signal?.aborted).toBe(true);
  expect(focus).toHaveBeenCalledOnce();
  await act(async () => pending.resolve());
  expect(panel()).toBeNull();
});

test("未保存時と変換中には検索せず、通信エラー後は同じ参照から再検索できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(result);
  vi.stubGlobal("grove", { invoke });
  const open = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(true);
  const view = render(<Editor dirty open={open} />);
  fireEvent.click(search());
  view.rerender(<Editor open={open} />);
  const main = screen.getByRole("main");
  main.setAttribute("data-editor-composing", "");
  fireEvent.click(search());
  main.removeAttribute("data-editor-composing");
  expect(panel()).toBeNull();
  fireEvent.click(search());
  await screen.findByText("POM を読み込めませんでした。");
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  fireEvent.click(search());
  const property = await screen.findByRole("button", {
    name: /プロパティ宣言を開く/,
  });
  fireEvent.click(property);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "宣言を確認できませんでした",
  );
  fireEvent.click(property);
  await waitFor(() => expect(panel()).toBeNull());
  expect(open.mock.calls[1][0]).toEqual(location);
  expect(invoke).toHaveBeenCalledTimes(2);
});
