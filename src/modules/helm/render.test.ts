import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { helmSandbox, renderHelm } from "./render.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform !== "linux")(
  "作業ツリー内を指す実行ファイルを飛ばし、ホスト側の実体を選ぶ",
  async () => {
    const fixture = await mkdtemp(join(tmpdir(), "grove-helm-path-test-"));
    try {
      const checkout = join(fixture, "checkout");
      const aliases = join(fixture, "aliases");
      const host = join(fixture, "host");
      await Promise.all([mkdir(checkout), mkdir(aliases), mkdir(host)]);
      await writeFile(join(checkout, "helm"), "", { mode: 0o700 });
      await symlink(join(checkout, "helm"), join(aliases, "helm"));
      await mkdir(join(aliases, "bwrap"));
      for (const name of ["helm", "bwrap"])
        await writeFile(join(host, name), "", { mode: 0o700 });
      vi.stubEnv("PATH", [".", checkout, aliases, host].join(delimiter));
      expect(await helmSandbox([checkout])).toEqual({
        helm: join(host, "helm"),
        bubblewrap: join(host, "bwrap"),
      });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "隔離の起動に失敗した診断を返さず、診断が長くても同じ状態を返す",
  async () => {
    const fixture = await mkdtemp(join(tmpdir(), "grove-helm-sandbox-test-"));
    try {
      const bwrap = join(fixture, "fixture-bwrap");
      await writeFile(
        bwrap,
        `#!/bin/sh\nprintf '%s' 'bwrap: fixture-diagnostic' >&2\nprintf '%s' '${"x".repeat(4000)}' >&2\nexit 1\n`,
        { mode: 0o700 },
      );
      expect(
        await renderHelm(
          { helm: bwrap, bubblewrap: bwrap },
          [],
          {
            chart: "Chart.yaml",
            namespace: "preview",
            release: "review",
            values: [],
          },
          new AbortController().signal,
        ),
      ).toEqual({ kind: "unavailable" });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);
