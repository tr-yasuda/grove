import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi, type TestContext } from "vitest";
import {
  recheckViteTarget,
  ViteTargetChanged,
  vitePreviewTarget,
} from "./target.ts";

function worktree(context: TestContext) {
  const temporary = mkdtempSync(join(tmpdir(), "grove-vite-target-"));
  context.onTestFinished(() =>
    rmSync(temporary, { recursive: true, force: true }),
  );
  const cwd = join(temporary, "tree");
  const vitePackage = join(cwd, "node_modules", "vite");
  mkdirSync(vitePackage, { recursive: true });
  const manifest = join(vitePackage, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      name: "vite",
      version: "8.1.0",
      exports: { ".": "./index.mjs" },
    }),
  );
  writeFileSync(join(vitePackage, "index.mjs"), "export {};");
  return { temporary, cwd, vitePackage, manifest };
}

afterEach(() => vi.unstubAllEnvs());

it("Node.js を見つけられない場合は作業先の Vite を起動候補にしない", (context) => {
  const { cwd } = worktree(context);
  vi.stubEnv("PATH", "");
  expect(vitePreviewTarget(cwd)).toBeUndefined();
});

it.runIf(process.platform === "linux")(
  "承認後に入口を作業ツリー外のファイルへ変更すると起動を拒む",
  (context) => {
    const { temporary, cwd, vitePackage } = worktree(context);
    const approved = vitePreviewTarget(cwd);
    if (!approved) throw Error("試験用の Vite を確認できません。");
    const entry = join(vitePackage, "index.mjs");
    const outside = join(temporary, "outside.mjs");
    writeFileSync(outside, "export {};");
    rmSync(entry);
    symlinkSync(outside, entry);
    expect(() => vitePreviewTarget(cwd)).toThrow(ViteTargetChanged);
    expect(() => recheckViteTarget(cwd, approved.identity)).toThrow(
      ViteTargetChanged,
    );
  },
);

it.runIf(process.platform === "linux")(
  "Vite の manifest がディレクトリなら起動を拒む",
  (context) => {
    const { cwd, manifest } = worktree(context);
    rmSync(manifest);
    mkdirSync(manifest);
    expect(() => vitePreviewTarget(cwd)).toThrow(ViteTargetChanged);
  },
);
