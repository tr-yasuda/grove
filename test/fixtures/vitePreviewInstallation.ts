import {
  cpSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

export function installVite(cwd: string) {
  const vitePackage = dirname(
    realpathSync(require.resolve("vite/package.json")),
  );
  const dependencies = join(cwd, "node_modules");
  mkdirSync(dependencies);
  cpSync(vitePackage, join(dependencies, "vite"), { recursive: true });
  const installed = dirname(vitePackage);
  for (const name of readdirSync(installed)) {
    if (name !== "vite" && name !== "node_modules")
      symlinkSync(join(installed, name), join(dependencies, name));
  }
}
