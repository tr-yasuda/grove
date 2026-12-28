import { defineConfig } from "vitest/config";
import base from "./vite.config.ts";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "test/project-replace.property.test.ts",
      "test/project-replace.test.ts",
    ],
  },
});
