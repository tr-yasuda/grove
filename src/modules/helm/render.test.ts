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

const request = {
  chart: "deploy/Chart.yaml",
  namespace: "preview",
  release: "review",
  values: [],
};

it.skipIf(process.platform !== "linux").each([
  ["bwrap: fixture-diagnostic", "unavailable"],
  [
    "Error: An error occurred while checking for chart dependencies.",
    "missingDependencies",
  ],
  ["Error: invalid fixture template", "renderFailed"],
])(
  "隔離プロセスの終了診断 (%s) を分類し、診断本文を返さない",
  async (diagnostic, kind) => {
    const fixture = await mkdtemp(join(tmpdir(), "grove-helm-sandbox-test-"));
    try {
      const bubblewrap = join(fixture, "fixture-bwrap");
      await writeFile(
        bubblewrap,
        `#!/bin/sh
printf '%s' '${diagnostic}${"x".repeat(4000)}' >&2
exit 1
`,
        { mode: 0o700 },
      );
      expect(
        await renderHelm(
          { helm: "/fixture/helm", bubblewrap },
          [],
          request,
          new AbortController().signal,
        ),
      ).toEqual({ kind });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "採取した入力を値ファイルの指定順に別々の記述子で隔離プロセスへ渡す",
  async () => {
    const fixture = await mkdtemp(join(tmpdir(), "grove-helm-render-test-"));
    try {
      const bubblewrap = join(fixture, "fixture-bwrap");
      await writeFile(
        bubblewrap,
        `#!${process.execPath}
const { readFileSync } = require("node:fs");
process.stdout.write(JSON.stringify({
  args: process.argv.slice(2),
  input: [3, 4, 5].map((fd) => readFileSync(fd, "utf8")),
  inherited: process.env.GROVE_TEST_HELM_HOST_MARKER ?? null,
}));
`,
        { mode: 0o700 },
      );
      vi.stubEnv("GROVE_TEST_HELM_HOST_MARKER", "host-only-fixture");

      const result = await renderHelm(
        { helm: "/fixture/helm", bubblewrap },
        [
          {
            path: "/input/chart/Chart.yaml",
            bytes: Buffer.from("chart-fixture"),
          },
          { path: "/input/value-0.yaml", bytes: Buffer.from("first-value") },
          { path: "/input/value-1.yaml", bytes: Buffer.from("second-value") },
        ],
        { ...request, values: ["primary.yaml", "override.yaml"] },
        new AbortController().signal,
      );
      expect(result.kind).toBe("rendered");
      if (result.kind !== "rendered")
        throw Error("試験用プロセスの応答がありません。");
      expect(JSON.parse(result.manifest.toString("utf8"))).toEqual({
        args: [
          "--unshare-all",
          "--die-with-parent",
          "--new-session",
          "--clearenv",
          "--ro-bind",
          "/fixture/helm",
          "/helm",
          "--tmpfs",
          "/tmp",
          "--setenv",
          "HOME",
          "/tmp",
          "--setenv",
          "KUBECONFIG",
          "/tmp/kubeconfig",
          "--setenv",
          "GOMEMLIMIT",
          "128MiB",
          "--ro-bind-data",
          "3",
          "/input/chart/Chart.yaml",
          "--ro-bind-data",
          "4",
          "/input/value-0.yaml",
          "--ro-bind-data",
          "5",
          "/input/value-1.yaml",
          "--",
          "/helm",
          "template",
          "review",
          "/input/chart",
          "--namespace",
          "preview",
          "--dry-run=client",
          "--include-crds",
          "--values",
          "/input/value-0.yaml",
          "--values",
          "/input/value-1.yaml",
        ],
        input: ["chart-fixture", "first-value", "second-value"],
        inherited: null,
      });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux").each([
  [8 * 1024 * 1024, "rendered"],
  [8 * 1024 * 1024 + 1, "limited"],
] as const)(
  "マニフェストを 8 MiB まで受け取り、超過時は本文を返さない（%i バイト）",
  async (bytes, kind) => {
    const fixture = await mkdtemp(join(tmpdir(), "grove-helm-output-test-"));
    try {
      const bubblewrap = join(fixture, "fixture-bwrap");
      await writeFile(
        bubblewrap,
        `#!/bin/sh
printf '%${bytes}s' x
`,
        { mode: 0o700 },
      );
      const result = await renderHelm(
        { helm: "/fixture/helm", bubblewrap },
        [],
        request,
        new AbortController().signal,
      );
      expect(result.kind).toBe(kind);
      expect("manifest" in result ? result.manifest.length : undefined).toBe(
        kind === "rendered" ? bytes : undefined,
      );
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);
