import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const app = Object.assign(new EventEmitter(), {
  requestSingleInstanceLock: vi.fn(() => true),
  whenReady: vi.fn(async () => {}),
  exit: vi.fn(),
});
const showErrorBox = vi.fn();
const start = vi.fn();
vi.mock("electron", () => ({ app, dialog: { showErrorBox } }));
vi.mock("./desktop.ts", () => ({ start }));

const originalArguments = process.argv;
beforeEach(() => {
  process.argv = ["grove"];
  const window = {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => true),
    restore: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  };
  start.mockResolvedValue(window);
});
afterEach(() => {
  process.argv = originalArguments;
  app.removeAllListeners();
  vi.resetAllMocks();
  app.requestSingleInstanceLock.mockReturnValue(true);
  app.whenReady.mockResolvedValue(undefined);
  vi.restoreAllMocks();
  vi.resetModules();
});

it("端末から起動したときは最初の位置を画面へ渡し、以後の起動を同じ画面に通知する", async () => {
  process.argv = ["grove", "open", "--line", "2", "README.md"];
  await import("./main.ts");
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  const [requests] = start.mock.calls[0];
  const window = await start.mock.results[0].value;
  const expected = { file: resolve("README.md"), line: 2, column: 1 };
  expect(app.requestSingleInstanceLock).toHaveBeenCalledWith({
    open: expected,
  });
  const sessions = () => [{ id: "current", cwd: process.cwd() }];

  app.emit("second-instance", {}, [], "/", { open: { ...expected, line: 3 } });
  expect(window.restore).toHaveBeenCalledOnce();
  expect(window.focus).toHaveBeenCalledOnce();
  expect(window.webContents.send).toHaveBeenCalledWith("desktop-open");
  expect(await requests.take(sessions)).toEqual({
    kind: "location",
    location: { session: "current", path: "README.md", line: 2, column: 1 },
  });
  expect(await requests.take(sessions)).toEqual({
    kind: "location",
    location: { session: "current", path: "README.md", line: 3, column: 1 },
  });
  window.isMinimized.mockReturnValue(false);
  app.emit("second-instance", {}, [], "/", {});
  expect(window.restore).toHaveBeenCalledOnce();
  expect(window.focus).toHaveBeenCalledTimes(2);
  window.isDestroyed.mockReturnValue(true);
  app.emit("second-instance", {}, [], "/", undefined);
  expect(window.focus).toHaveBeenCalledTimes(2);
  expect(await requests.take(sessions)).toBeUndefined();
});

it("端末から指定したファイルと空の比較を同じ画面に順番に渡す", async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "grove-compare-cli-")),
  );
  try {
    const left = join(directory, "比較 元.txt");
    const right = join(directory, "-右.txt");
    await Promise.all([
      writeFile(left, "左の本文\n"),
      writeFile(right, "右の本文\n"),
    ]);
    vi.spyOn(process, "cwd").mockReturnValue(directory);
    process.argv = ["grove", "compare", "--", "比較 元.txt", "-右.txt"];
    await import("./main.ts");
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    const [requests] = start.mock.calls[0];
    const window = await start.mock.results[0].value;
    expect(app.requestSingleInstanceLock).toHaveBeenCalledWith({
      compare: { paths: [left, right] },
    });

    app.emit("second-instance", {}, ["open", "ignored"], "/", {
      compare: { paths: [] },
    });
    expect(window.webContents.send).toHaveBeenCalledWith("desktop-open");
    expect(await requests.take(() => [])).toEqual({
      kind: "comparison",
      files: [
        { path: left, text: "左の本文\n" },
        { path: right, text: "右の本文\n" },
      ],
    });
    expect(await requests.take(() => [])).toEqual({
      kind: "comparison",
      files: [],
    });
    expect(await requests.take(() => [])).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("起動済みの画面への引き渡しでは別のウィンドウやDBを開かない", async () => {
  app.requestSingleInstanceLock.mockReturnValue(false);
  process.argv = ["grove", "open", "index.ts"];
  await import("./main.ts");
  expect(app.exit).toHaveBeenCalledWith(0);
  expect(start).not.toHaveBeenCalled();
});

it("ファイル数が不正なら既存の画面を開かず比較の使用方法を返す", async () => {
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  process.argv = ["grove", "compare", "README.md"];
  await import("./main.ts");
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "Usage: grove compare [--] [A B [C]]\n",
  );
  expect(app.exit).toHaveBeenCalledWith(2);
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
});

it("不正な引数で起動せず、端末に使用方法を返す", async () => {
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  process.argv = ["grove", "open", "--line", "0", "README.md"];
  await import("./main.ts");
  expect(write).toHaveBeenCalledWith(
    expect.stringContaining("Usage: grove open"),
  );
  expect(app.exit).toHaveBeenCalledWith(2);
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
});

it("画面を起動できなかったときは既存の起動エラーの表示と終了コードを維持する", async () => {
  start.mockRejectedValue(Error("profile is busy"));
  await import("./main.ts");
  await vi.waitFor(() => expect(app.exit).toHaveBeenCalledWith(1));
  expect(app.requestSingleInstanceLock).toHaveBeenCalledWith(undefined);
  expect(showErrorBox).toHaveBeenCalledWith(
    "Grove を起動できませんでした",
    "Error: profile is busy",
  );
});
