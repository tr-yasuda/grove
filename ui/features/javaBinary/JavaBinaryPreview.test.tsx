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
import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { JavaBinaryPreview } from "./JavaBinaryPreview.tsx";

afterEach(cleanup);

test("JAR の実エントリーを絞り込み、同じ一覧の版で表示し、別の選択が古い内容を消す", async () => {
  const pending = deferred<{ mode: "bytecode"; text: string }>();
  const readEntry = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("The JAR changed"));
  const archiveVersion = "d".repeat(64);
  const releaseEntry = "META-INF/versions/21/Sample.class";
  const invoke = vi.fn<Window["grove"]["invoke"]>(
    async (method, _session, _path, request) => {
      if (
        method !== "javaBinaryView" ||
        !request ||
        typeof request !== "object" ||
        !("mode" in request)
      )
        throw new Error(method);
      if (request.mode === "entries") {
        return {
          mode: "entries",
          archiveVersion,
          entries: [
            { path: "Sample.class", release: null },
            ...Array.from({ length: 100 }, (_, index) => ({
              path: `Other${index}.class`,
              release: null,
            })),
            { path: releaseEntry, release: 21 },
          ],
        };
      }
      return readEntry(request);
    },
  );
  window.grove = { invoke, on: () => () => {} };
  const reload = vi.fn();
  render(
    <JavaBinaryPreview
      session="session"
      path="fixture.jar"
      archive
      onOpened={() => {}}
      onReload={reload}
    />,
  );
  const selector = await screen.findByRole("combobox", {
    name: "クラスのエントリー",
  });
  const filter = screen.getByRole("searchbox", {
    name: "エントリーを絞り込む",
  });
  expect(
    within(selector).queryByRole("option", { name: releaseEntry }),
  ).toBeNull();
  expect(
    screen.getByText("目的のクラスが見つからない場合は絞り込んでください。"),
  ).toBeTruthy();

  fireEvent.change(filter, { target: { value: "SAMPLE" } });
  expect(
    within(selector).getByRole("option", { name: releaseEntry }),
  ).toBeTruthy();
  expect(
    within(selector).queryByRole("option", { name: "Other0.class" }),
  ).toBeNull();
  fireEvent.change(selector, { target: { value: releaseEntry } });
  const bytecode = screen.getByRole("button", { name: "バイトコードを表示" });
  expect(screen.getByText("リリース 21")).toBeTruthy();
  fireEvent.click(bytecode);
  expect(readEntry).toHaveBeenCalledWith({
    mode: "bytecode",
    archive: { entry: releaseEntry, archiveVersion },
  });
  fireEvent.click(screen.getByRole("button", { name: "Java を表示" }));
  expect(readEntry).toHaveBeenCalledTimes(1);
  await act(async () =>
    pending.resolve({ mode: "bytecode", text: "bipush 21" }),
  );
  await screen.findByText("bipush 21");

  fireEvent.change(selector, { target: { value: "Sample.class" } });
  expect(screen.queryByText("bipush 21")).toBeNull();
  fireEvent.click(bytecode);
  expect(readEntry).toHaveBeenLastCalledWith({
    mode: "bytecode",
    archive: { entry: "Sample.class", archiveVersion },
  });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("バイトコードを表示できませんでした");
  expect(screen.queryByText("bipush 21")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

test("ファイル移動後に以前の読込が成功しても開いたファイルとして記録しない", async () => {
  const pending = deferred<{
    mode: "bytecode";
    text: string;
    binaryVersion: string;
  }>();
  const invoke = vi.fn<Window["grove"]["invoke"]>(
    async (method, _session, path) => {
      if (method === "cancelJavaBinaryView")
        throw new Error("The previous request is no longer available");
      if (method !== "javaBinaryView") throw new Error(method);
      if (path === "Old.class") return pending.promise;
      return {
        mode: "bytecode",
        text: "New bytecode",
        binaryVersion: "a".repeat(64),
      };
    },
  );
  window.grove = { invoke, on: () => () => {} };
  const oldOpened = vi.fn();
  const newOpened = vi.fn();
  const { rerender } = render(
    <JavaBinaryPreview
      key="old"
      session="session"
      path="Old.class"
      archive={false}
      onOpened={oldOpened}
      onReload={() => {}}
    />,
  );
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const oldRequestId = invoke.mock.calls[0]?.[4];
  rerender(
    <JavaBinaryPreview
      key="new"
      session="session"
      path="New.class"
      archive={false}
      onOpened={newOpened}
      onReload={() => {}}
    />,
  );
  await screen.findByText("New bytecode");
  expect(invoke).toHaveBeenCalledWith(
    "cancelJavaBinaryView",
    "session",
    oldRequestId,
  );
  await act(async () =>
    pending.resolve({
      mode: "bytecode",
      text: "Old bytecode",
      binaryVersion: "b".repeat(64),
    }),
  );
  expect(screen.queryByText("Old bytecode")).toBeNull();
  expect(oldOpened).not.toHaveBeenCalled();
  expect(newOpened).toHaveBeenCalledOnce();
});
