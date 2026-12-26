import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export async function installPrettierFixture(cwd: string) {
  const require = createRequire(import.meta.url);
  const packagePath =
    process.env.GROVE_TEST_PRETTIER ??
    dirname(require.resolve("prettier/package.json"));
  const modules = join(cwd, "node_modules");
  await mkdir(modules, { recursive: true });
  await cp(packagePath, join(modules, "prettier"), { recursive: true });
}
