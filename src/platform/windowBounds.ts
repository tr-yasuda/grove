import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { BrowserWindow, Rectangle, Screen } from "electron";
import { z } from "zod";
import { logger } from "./logger.ts";

const defaultSize = { width: 1540, height: 960 };
const minimumSize = { width: 1020, height: 660 };
const savedWindow = z.object({
  x: z.int32(),
  y: z.int32(),
  width: z.int32().positive(),
  height: z.int32().positive(),
  maximized: z.boolean(),
});
type SavedWindow = z.infer<typeof savedWindow>;

function overlap(area: Rectangle, frame: Rectangle) {
  const width =
    Math.min(area.x + area.width, frame.x + frame.width) -
    Math.max(area.x, frame.x);
  const height =
    Math.min(area.y + area.height, frame.y + frame.height) -
    Math.max(area.y, frame.y);
  return Math.max(0, width) * Math.max(0, height);
}

// Electron の座標は DIP。原点より左や上に配置した画面もそのまま扱う。
export function fitWindow(
  primary: Rectangle,
  areas: Rectangle[],
  frame?: Rectangle,
) {
  const area = frame
    ? areas.reduce(
        (best, candidate) =>
          overlap(candidate, frame) > overlap(best, frame) ? candidate : best,
        primary,
      )
    : primary;
  const minWidth = Math.min(minimumSize.width, area.width);
  const minHeight = Math.min(minimumSize.height, area.height);
  const width = Math.min(
    area.width,
    Math.max(minWidth, frame?.width ?? defaultSize.width),
  );
  const height = Math.min(
    area.height,
    Math.max(minHeight, frame?.height ?? defaultSize.height),
  );
  const center = !frame || overlap(area, frame) === 0;
  const x = center
    ? area.x + Math.floor((area.width - width) / 2)
    : Math.max(area.x, Math.min(frame.x, area.x + area.width - width));
  const y = center
    ? area.y + Math.floor((area.height - height) / 2)
    : Math.max(area.y, Math.min(frame.y, area.y + area.height - height));
  return { x, y, width, height, minWidth, minHeight };
}

function currentLayout(screen: Screen, frame?: Rectangle) {
  // ディスプレイ未確定時や Chromium headless の 1×1 仮想画面では、
  // ウィンドウを操作不能な最小寸法で保存しない。
  const usable = (area: Rectangle) => area.width > 1 && area.height > 1;
  const primary = screen.getPrimaryDisplay().workArea;
  const areas = screen
    .getAllDisplays()
    .map((display) => display.workArea)
    .filter(usable);
  const fallback = areas[0] ?? { x: 0, y: 0, ...defaultSize };
  return fitWindow(usable(primary) ? primary : fallback, areas, frame);
}

export function restoreWindow(screen: Screen, file: string) {
  let saved: SavedWindow | undefined;
  try {
    saved = savedWindow.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT")
      logger.warn("ウィンドウ位置を復元できないため、既定の位置で開きます。");
  }
  return {
    bounds: currentLayout(screen, saved),
    maximized: saved?.maximized ?? false,
  };
}

export function trackWindow(win: BrowserWindow, screen: Screen, file: string) {
  const adjust = () => {
    if (win.isDestroyed()) return;
    const frame = win.getNormalBounds();
    const { minWidth, minHeight, ...bounds } = currentLayout(screen, frame);
    win.setMinimumSize(minWidth, minHeight);
    // 最大化・全画面・最小化の解除は OS に任せ、通常表示に戻った時点で補正する。
    if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
    if (
      frame.x !== bounds.x ||
      frame.y !== bounds.y ||
      frame.width !== bounds.width ||
      frame.height !== bounds.height
    )
      win.setBounds(bounds);
  };
  screen.on("display-removed", adjust);
  screen.on("display-metrics-changed", adjust);
  win.on("restore", adjust);
  win.on("unmaximize", adjust);
  win.on("leave-full-screen", adjust);
  win.once("closed", () => {
    screen.off("display-removed", adjust);
    screen.off("display-metrics-changed", adjust);
  });
  win.on("close", () => {
    const temporary = file + "." + randomUUID();
    try {
      const state = savedWindow.parse({
        ...win.getNormalBounds(),
        maximized: win.isMaximized(),
      });
      writeFileSync(temporary, JSON.stringify(state), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporary, file);
    } catch {
      logger.warn("ウィンドウ位置を保存できませんでした。");
      try {
        rmSync(temporary, { force: true });
      } catch {
        // ウィンドウ設定の書き込みに失敗しても作業の保存と終了を妨げない。
      }
    }
  });
}
