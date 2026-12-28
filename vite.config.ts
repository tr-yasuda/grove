import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { rendererBoundary } from "./scripts/renderer-boundary.ts";

const backendDirectory = join(import.meta.dirname, "src");

export default defineConfig({
  plugins: [rendererBoundary(backendDirectory), tailwindcss()],
  worker: { plugins: () => [rendererBoundary(backendDirectory)] },
  resolve: {
    alias: {
      // Monaco's fallback URL otherwise builds a second copy of the TypeScript worker.
      "ts.worker.js": join(
        import.meta.dirname,
        "ui/features/editor/typescript.worker.ts",
      ),
    },
  },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts", "test/*.test.ts"],
  },
});
