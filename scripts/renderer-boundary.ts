import { realpathSync } from "node:fs";
import { normalizePath, type Plugin } from "vite";

export function rendererBoundary(backendDirectory: string): Plugin {
  const backendPrefix = `${normalizePath(realpathSync(backendDirectory))}/`;
  return {
    name: "grove-renderer-boundary",
    apply: "build",
    enforce: "pre",
    load(id) {
      if (id.startsWith(backendPrefix)) {
        this.error(`レンダラーは ${id} を実行時に読み込めません`);
      }
      return null;
    },
  };
}
