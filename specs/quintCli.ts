import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { z } from "zod";

// ロックしたパッケージの公開コマンドを参照する。シェルやグローバルのPATHは使わない。
const manifestPath = createRequire(import.meta.url).resolve(
  "@informalsystems/quint/package.json",
);
const manifest = z
  .object({ bin: z.object({ quint: z.string().min(1) }) })
  .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
const executable = resolve(dirname(manifestPath), manifest.bin.quint);
const modelCheckTimeoutMs = 120_000;

export function runQuint(args: string[], timeout = modelCheckTimeoutMs) {
  return execFileSync(process.execPath, [executable, ...args], {
    encoding: "utf8",
    timeout,
  });
}

export function quint(...args: string[]) {
  return runQuint(args);
}
