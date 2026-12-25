import { join } from "node:path";
import { parseFromFilesSync } from "editorconfig";
import { read } from "../../git.ts";
const MAX_TAB_WIDTH = 16;
export async function indentation(cwd: string, path: string) {
  const dirs = path.split("/").slice(0, -1),
    configs = [];
  for (;;) {
    const file = [...dirs, ".editorconfig"].join("/");
    try {
      const raw = await read(cwd, file);
      configs.push({ name: join(cwd, file), contents: Buffer.from(raw) });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (!dirs.length) break;
    dirs.pop();
  }
  // parse(path, {root}) はリンクをたどる。検査済みの内容だけで継承と
  // パターン照合を行うため、互換APIをここに限って使う（docs/package-ui.md）。
  const props = parseFromFilesSync(join(cwd, path), configs);
  const width =
    props.indent_size === "tab" ? props.tab_width : props.indent_size;
  const style = props.indent_style;
  return {
    tabSize:
      typeof width === "number" &&
      Number.isInteger(width) &&
      width > 0 &&
      width <= MAX_TAB_WIDTH
        ? width
        : undefined,
    insertSpaces:
      style === "space" ? true : style === "tab" ? false : undefined,
  };
}
