import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { rendererBoundary } from "./scripts/renderer-boundary.ts";

const backendDirectory = join(import.meta.dirname, "src");

export default defineConfig({
  plugins: [rendererBoundary(backendDirectory), tailwindcss()],
  worker: { plugins: () => [rendererBoundary(backendDirectory)] },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts", "test/*.test.ts"],
  },
});
