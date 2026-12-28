import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { test, expect } from "vitest";
import { rendererBoundary } from "../scripts/renderer-boundary.ts";

async function buildRenderer(sources: Record<string, string>) {
  const project = await mkdtemp(join(tmpdir(), "grove-renderer-boundary-"));
  try {
    const root = join(project, "ui");
    const backend = join(project, "src");
    await mkdir(root);
    await mkdir(backend);
    await writeFile(join(backend, "model.ts"), "export class Model {}");
    await writeFile(
      join(root, "index.html"),
      '<script type="module" src="/main.ts"></script>',
    );
    await Promise.all(
      Object.entries(sources).map(([name, source]) =>
        writeFile(join(root, name), source),
      ),
    );
    await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [rendererBoundary(backend)],
      worker: { plugins: () => [rendererBoundary(backend)] },
      build: { write: false },
    });
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

test("レンダラーはバックエンドの型とレンダラー内のWorkerを参照してビルドできる", async () => {
  await expect(
    buildRenderer({
      "main.ts": `
        import type { Model } from "../src/model.ts";
        export type Selection = Model;
        new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }).terminate();
      `,
      "worker.ts": 'self.postMessage("ready");',
    }),
  ).resolves.toBeUndefined();
});

test("globでバックエンドのコードを読み込むとビルドに失敗する", async () => {
  await expect(
    buildRenderer({
      "main.ts": `
        const modules = import.meta.glob("../src/*.ts", { eager: true });
        document.body.textContent = String(Object.values(modules)[0]);
      `,
    }),
  ).rejects.toMatchObject({
    message: expect.stringMatching(/grove-renderer-boundary.*src\/model\.ts/s),
  });
});

test("レンダラーのWorkerからバックエンドを読み込むとビルドに失敗する", async () => {
  await expect(
    buildRenderer({
      "main.ts":
        'new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }).terminate();',
      "worker.ts": `
        import { Model } from "../src/model.ts";
        self.postMessage(new Model());
      `,
    }),
  ).rejects.toMatchObject({
    message: expect.stringMatching(/grove-renderer-boundary.*src\/model\.ts/s),
  });
});

test("JavaScriptを経由してバックエンドを読み込むとビルドに失敗する", async () => {
  await expect(
    buildRenderer({
      "main.ts": 'import "./model.js";',
      "model.js": `
        import { Model } from "../src/model.ts";
        document.body.textContent = String(Model);
      `,
    }),
  ).rejects.toMatchObject({
    message: expect.stringMatching(/grove-renderer-boundary.*src\/model\.ts/s),
  });
});
