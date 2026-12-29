// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JavaBundleReference as BundleReference } from "../../../src/modules/resourceBundles/contracts.ts";
import { deferred } from "../../../test/deferred.ts";
import { JavaBundleReference } from "./JavaBundleReference.tsx";

const title = "翻訳の定義を探す";
const javaPath = "web/src/main/java/example/Labels.java";
const version = "a".repeat(64);
const result: BundleReference = {
  kind: "found",
  basePath: "web/src/main/resources/example/labels.properties",
  resourceRoot: "web/src/main/resources",
  key: "title",
};

vi.mock("../editor/textVersion.ts", () => ({
  textVersion: async () => "a".repeat(64),
}));

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function setup(
  invoke: ReturnType<typeof vi.fn>,
  options?: { dirty?: boolean; noCursor?: boolean },
) {
  vi.stubGlobal("grove", { invoke });
  const openLocation = vi.fn().mockResolvedValue(true);
  const view = render(
    <JavaBundleReference
      session="session"
      path={javaPath}
      saved="source"
      dirty={options?.dirty ?? false}
      pane={{
        current: {
          getPosition: () =>
            options?.noCursor ? null : { lineNumber: 4, column: 8 },
        } as editor.IStandaloneCodeEditor,
      }}
      openLocation={openLocation}
    />,
  );
  const launcher = screen.getByRole("button", { name: title });
  fireEvent.click(launcher);
  return { launcher, openLocation, view };
}

test("未保存の編集がある場合は検索せず保存を案内する", () => {
  const invoke = vi.fn();
  setup(invoke, { dirty: true });
  expect(
    screen.getByText("Java ファイルを保存してから探してください。"),
  ).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

test("カーソルが用意できるまでは要求を送らない", () => {
  const invoke = vi.fn();
  setup(invoke, { noCursor: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

test("閉じた検索の遅い結果を表示せず、同じ要求を中断する", async () => {
  const held = deferred<BundleReference>();
  const invoke = vi.fn((method: string, ..._args: unknown[]) =>
    method === "javaBundleReference" ? held.promise : Promise.resolve(),
  );
  const { launcher } = setup(invoke);
  expect(screen.getByText("Java のキー参照を確認しています…")).toBeTruthy();
  await act(async () => {});
  expect(invoke).toHaveBeenCalledWith(
    "javaBundleReference",
    "session",
    { path: javaPath, version, line: 4, column: 8 },
    expect.any(String),
  );
  fireEvent.click(screen.getByRole("button", { name: "完了" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaBundleReference",
    "session",
    invoke.mock.calls[0][3],
  );
  await act(async () => {
    held.resolve(result);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(launcher);
});

test("対象キーと Java の版で比較を開き、同じ Java の版を行移動にも使う", async () => {
  const file = {
    path: result.basePath,
    encoding: "utf-8",
    version: "b".repeat(64),
    editorCompatible: true,
  };
  const invoke = vi.fn(async (method: string) => {
    if (method === "javaBundleReference") return result;
    return {
      root: "labels.properties",
      roots: ["labels.properties"],
      rootPresent: true,
      locales: [],
      localePresent: false,
      rows: [
        {
          key: "title",
          base: {
            file,
            value: "Welcome",
            definitions: [
              { line: 2, value: "Welcome", sourceText: "title=Welcome" },
            ],
          },
          otherDuplicates: [],
        },
      ],
    };
  });
  const { openLocation } = setup(invoke);
  const dialog = within(
    await screen.findByRole("dialog", { name: "翻訳差分" }),
  );
  const definition = await dialog.findByRole("button", {
    name: "labels.properties · 2 行",
  });
  expect(invoke).toHaveBeenLastCalledWith("resourceBundle", "session", {
    path: result.basePath,
    reference: { key: "title", sourceFile: { path: javaPath, version } },
  });
  await act(async () => {
    fireEvent.click(definition);
  });
  expect(openLocation).toHaveBeenCalledExactlyOnceWith(
    {
      session: "session",
      path: file.path,
      line: 2,
      version: file.version,
      sourceFile: { path: javaPath, version },
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

test("解析で受け取った状態と通信失敗を案内する", async () => {
  const busy = setup(vi.fn().mockResolvedValue({ kind: "busy" }));
  expect(
    await screen.findByText("別の Java の翻訳参照を解析しています。"),
  ).toBeTruthy();
  busy.view.unmount();
  setup(vi.fn().mockRejectedValue(Error("IPC disconnected")));
  expect(
    await screen.findByText("Java ファイルを解析できませんでした。"),
  ).toBeTruthy();
});

test("JDK の条件を満たさない場合は導入案内を表示する", async () => {
  setup(vi.fn().mockResolvedValue({ kind: "jdk" }));
  expect(
    await screen.findByText("JDK 17 以降の java を PATH に追加してください。"),
  ).toBeTruthy();
});
