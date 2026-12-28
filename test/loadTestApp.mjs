import { writeSync } from "node:fs";

// 起動時の import 失敗を Electron に渡すと、エラーダイアログが閉じられず CI が止まる。
export async function loadTestApp(
  desktop = new URL("../out/desktop.js", import.meta.url),
) {
  try {
    const { start } = await import(desktop);
    const { logger } = await import("../out/platform/logger.js");
    if (typeof start !== "function")
      throw Error("desktop.js に start がありません。");
    if (
      typeof logger?.info !== "function" ||
      typeof logger?.error !== "function"
    )
      throw Error("logger.js の logger を使用できません。");
    return { start, logger };
  } catch (error) {
    writeSync(2, "試験アプリの読み込みに失敗しました。\n");
    try {
      const detail =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      writeSync(2, `${detail}\n`);
    } catch {
      writeSync(2, "例外を文字列に変換できません。\n");
    }
    process.exit(1);
  }
}
