import assert from "node:assert/strict";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API } from "typescript/sync";
import { runtimeReferences } from "./runtimeReferences.ts";

const app = realpathSync(process.argv[2]);
const out = join(app, "out");
const files = readdirSync(out, { recursive: true, encoding: "utf8" });
assert(files.includes("main.js") && files.includes("preload.cjs"));
using api = new API();
for (const file of files) {
  if (!/\.[cm]?js$/.test(file)) continue;
  const path = join(out, file);
  const { specifiers, requires } = runtimeReferences(
    api,
    path,
    readFileSync(path, "utf8"),
  );
  function check(specifier: string, resolve: () => string) {
    if (isBuiltin(specifier) || specifier === "electron") return;
    try {
      const target = realpathSync(resolve());
      assert(target.startsWith(app + sep) && statSync(target).isFile(), target);
    } catch (cause) {
      throw Error(`${file} から ${specifier} を配布物内で解決できません。`, {
        cause,
      });
    }
  }
  for (const specifier of specifiers)
    check(specifier, () =>
      fileURLToPath(import.meta.resolve(specifier, pathToFileURL(path))),
    );
  for (const specifier of requires) {
    // この2か所は利用者が選んだプロジェクトの実行ファイルに createRequire を束縛する。
    if (
      (file === "modules/editor/prettierWorker.js" &&
        specifier === "prettier") ||
      (file === "modules/vitePreview/child.js" && specifier === "vite")
    )
      continue;
    check(specifier, () => createRequire(path).resolve(specifier));
  }
}
