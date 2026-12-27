import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow, Screen } from "electron";
import { expect, test, vi } from "vitest";
import { logger } from "./logger.ts";
import { fitWindow, restoreWindow, trackWindow } from "./windowBounds.ts";

const primary = { x: 0, y: 30, width: 1920, height: 1050 };
const secondary = { x: -1920, y: -360, width: 1920, height: 1080 };
const frame = { x: -1750, y: -350, width: 1234, height: 876 };

test("左上の外部画面に収まる負の座標はそのまま復元する", () => {
  expect(fitWindow(primary, [primary, secondary], frame)).toMatchObject(frame);
});

test("二画面をまたぐウィンドウは重なりが広い側の作業領域へ戻す", () => {
  expect(
    fitWindow(primary, [primary, secondary], { ...frame, x: -1100 }),
  ).toMatchObject({ ...frame, x: -frame.width });
});

test("作業領域が既定の最小サイズより小さくてもタイトルバーまで収める", () => {
  const small = { x: 100, y: 50, width: 800, height: 600 };
  expect(fitWindow(small, [], frame)).toEqual({
    ...small,
    minWidth: 800,
    minHeight: 600,
  });
});

test("最大化したまま外部画面を外しても通常表示に戻った時に補正し、再起動時にも通常時の寸法と最大化を復元する", ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-bounds-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
  const file = join(scratch, "window.json");
  const displayEvents = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => ({ workArea: primary }),
    getAllDisplays: () => [{ workArea: primary }],
  });
  let maximized = true;
  let fullscreen = false;
  let minimized = false;
  let destroyed = false;
  let current = frame;
  const windowEvents = Object.assign(new EventEmitter(), {
    getNormalBounds: vi.fn(() => current),
    isDestroyed: () => destroyed,
    isMaximized: () => maximized,
    isFullScreen: () => fullscreen,
    isMinimized: () => minimized,
    setMinimumSize: vi.fn(),
    setBounds: vi.fn(),
  });
  const screen = displayEvents as unknown as Screen;
  trackWindow(windowEvents as unknown as BrowserWindow, screen, file);
  displayEvents.emit("display-removed");
  expect(windowEvents.setBounds).not.toHaveBeenCalled();
  maximized = false;
  fullscreen = true;
  displayEvents.emit("display-metrics-changed");
  expect(windowEvents.setBounds).not.toHaveBeenCalled();
  fullscreen = false;
  minimized = true;
  windowEvents.emit("leave-full-screen");
  expect(windowEvents.setBounds).not.toHaveBeenCalled();
  minimized = false;
  windowEvents.emit("restore");
  const expected = { ...frame, x: 343, y: 117 };
  expect(windowEvents.setBounds).toHaveBeenCalledExactlyOnceWith(expected);
  current = expected;
  displayEvents.emit("display-metrics-changed");
  expect(windowEvents.setBounds).toHaveBeenCalledOnce();
  maximized = true;
  windowEvents.emit("close");
  destroyed = true;
  windowEvents.getNormalBounds.mockClear();
  displayEvents.emit("display-removed");
  expect(windowEvents.getNormalBounds).not.toHaveBeenCalled();
  windowEvents.emit("closed");
  expect(displayEvents.listenerCount("display-removed")).toBe(0);
  expect(displayEvents.listenerCount("display-metrics-changed")).toBe(0);
  expect(restoreWindow(screen, file)).toMatchObject({
    bounds: expected,
    maximized: true,
  });
  writeFileSync(
    file,
    JSON.stringify({ ...frame, width: -100, maximized: true }),
  );
  expect(restoreWindow(screen, file)).toEqual({
    bounds: {
      x: 190,
      y: 75,
      width: 1540,
      height: 960,
      minWidth: 1020,
      minHeight: 660,
    },
    maximized: false,
  });
});

test("設定を保存できなくても画面は閉じられ、作成済みの一時ファイルを片付ける", ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-bounds-save-error-"));
  const storage = join(scratch, "window.json");
  mkdirSync(storage);
  writeFileSync(join(storage, "preserved"), "previous data");
  const warning = vi.spyOn(logger, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    warning.mockRestore();
    rmSync(scratch, { recursive: true, force: true });
  });
  const screen = new EventEmitter();
  const window = Object.assign(new EventEmitter(), {
    getNormalBounds: () => frame,
    isMaximized: () => false,
  });
  trackWindow(
    window as unknown as BrowserWindow,
    screen as unknown as Screen,
    storage,
  );
  expect(() => window.emit("close")).not.toThrow();
  window.emit("closed");
  expect(warning).toHaveBeenCalledExactlyOnceWith(
    "ウィンドウ位置を保存できませんでした。",
  );
  expect(readdirSync(scratch)).toEqual(["window.json"]);
  expect(readdirSync(storage)).toEqual(["preserved"]);
  expect(screen.listenerCount("display-removed")).toBe(0);
});

test("画面情報が未確定の1×1仮想画面では既定サイズを維持する", () => {
  const placeholder = { workArea: { x: 0, y: 0, width: 1, height: 1 } };
  const screen = {
    getPrimaryDisplay: () => placeholder,
    getAllDisplays: () => [placeholder],
  } as unknown as Screen;
  expect(restoreWindow(screen, "").bounds).toMatchObject({
    width: 1540,
    height: 960,
  });
});
