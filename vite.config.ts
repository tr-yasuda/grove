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
  oxc: { include: /\.([cm]?ts|[jt]sx)$/, jsx: { runtime: "automatic" } },
  test: {
    coverage: {
      provider: "v8",
      autoAttachSubprocess: true,
      reportOnFailure: true,
      thresholds: {
        statements: 94,
        branches: 90,
        functions: 94,
        lines: 96,
        "src/modules/claude/{auth,messages}.ts": { 100: true },
        "src/modules/codex/{decode,errors,usage}.ts": { 100: true },
        "src/modules/lsp/frames.ts": { 100: true },
        "src/modules/terminal/outputFlow.ts": { 100: true },
        "src/platform/jsonLines.ts": { 100: true },
        "src/preload.cts": { 100: true },
        "ui/features/activity/ActivityLog.tsx": { 100: true },
        "src/modules/git/pathFields.ts": { 100: true },
        "src/modules/github/delivery.ts": { 100: true },
        "ui/features/search/{fileIndex,fileSlots,search,searchIndex}.ts": {
          100: true,
        },
      },
      include: ["src/**/*.{ts,cts}", "ui/**/*.{ts,tsx}"],
      exclude: ["**/*.test.{ts,tsx}", "**/*.d.ts"],
      reporter: ["text-summary", "json-summary", "lcovonly", "html"],
    },
    include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts", "test/*.test.ts"],
  },
});
