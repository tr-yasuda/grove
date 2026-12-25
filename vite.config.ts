import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [tailwindcss()],
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts", "test/*.test.ts"],
  },
});
