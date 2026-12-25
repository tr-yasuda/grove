import { defineConfig } from "vitest/config";
export default defineConfig({
	test: { include: ["ui/**/*.test.{ts,tsx}", "src/**/*.test.ts"] },
	esbuild: { jsx: "automatic" },
});
