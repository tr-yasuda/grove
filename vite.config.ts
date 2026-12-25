import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [tailwindcss()],
  esbuild: { jsx: "automatic" },
  test: {
    include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts", "test/*.test.ts"],
  },
});
