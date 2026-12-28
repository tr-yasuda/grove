import { isAbsolute, relative } from "node:path";
import type { Plugin } from "vite";
import { validatePath } from "../git/validation.ts";

const MAX_IDENTITY_MAP_SOURCE_UNITS = 256 * 1024;

export function javascriptPreviewSourceMap(cwd: string): Plugin {
  return {
    name: "grove-vite-preview-javascript-source-map",
    enforce: "pre",
    applyToEnvironment(environment) {
      return environment.config.consumer === "client";
    },
    transform: {
      order: "pre",
      handler(code, id) {
        if (
          !isAbsolute(id) ||
          /[?#]/.test(id) ||
          !/\.[cm]?js$/i.test(id) ||
          code.length > MAX_IDENTITY_MAP_SOURCE_UNITS
        )
          return;
        const path = relative(cwd, id);
        try {
          validatePath(path);
        } catch {
          return;
        }
        if (path.split("/").includes("node_modules")) return;

        // Vite は開発時の import 書き換えのマップを作らない。
        // 変換済みのコードから代替マップを作る前に原本の版を保持する。
        const map = this.getCombinedSourcemap();
        if (map.sources.length !== 1 || map.sourcesContent?.[0] !== code)
          return;
        return { code, map: { ...map, x_groveViteIdentity: true } };
      },
    },
  };
}
