import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow, Screen } from "electron";
import * as fc from "fast-check";
import { expect, test, vi } from "vitest";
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

test("画面の原点、解像度、保存時の位置が変わっても画面内に収まり、補正を繰り返しても動かない", () => {
	const coordinate = fc.integer({ min: -20000, max: 20000 });
	const length = fc.integer({ min: 1, max: 16384 });
	const rectangle = fc.record({
		x: coordinate,
		y: coordinate,
		width: length,
		height: length,
	});
	fc.assert(
		fc.property(rectangle, rectangle, (area, previous) => {
			const fitted = fitWindow(area, [], previous);
			expect(fitted.x).toBeGreaterThanOrEqual(area.x);
			expect(fitted.y).toBeGreaterThanOrEqual(area.y);
			expect(fitted.x + fitted.width).toBeLessThanOrEqual(area.x + area.width);
			expect(fitted.y + fitted.height).toBeLessThanOrEqual(
				area.y + area.height,
			);
			expect(fitWindow(area, [], fitted)).toEqual(fitted);
		}),
	);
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
	const windowEvents = Object.assign(new EventEmitter(), {
		getNormalBounds: () => frame,
		isDestroyed: () => false,
		isMaximized: () => maximized,
		isFullScreen: () => false,
		isMinimized: () => false,
		setMinimumSize: vi.fn(),
		setBounds: vi.fn(),
	});
	const screen = displayEvents as unknown as Screen;
	trackWindow(windowEvents as unknown as BrowserWindow, screen, file);
	displayEvents.emit("display-removed");
	expect(windowEvents.setBounds).not.toHaveBeenCalled();
	maximized = false;
	windowEvents.emit("unmaximize");
	const expected = { ...frame, x: 343, y: 117 };
	expect(windowEvents.setBounds).toHaveBeenCalledWith(expected);
	maximized = true;
	windowEvents.emit("close");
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
		bounds: fitWindow(primary, []),
		maximized: false,
	});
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
