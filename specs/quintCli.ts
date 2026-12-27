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

function runQuint(args: string[], timeout = modelCheckTimeoutMs) {
  return execFileSync(process.execPath, [executable, ...args], {
    encoding: "utf8",
    timeout,
  });
}

export function typecheckQuint(spec: string) {
  return runQuint(["typecheck", spec]);
}

export function testQuint(spec: string) {
  return runQuint(["test", spec, "--backend=typescript"]);
}

export function checkSafety(spec: string) {
  return runQuint([
    "run",
    spec,
    "--backend=typescript",
    "--invariant=safe",
    "--max-steps=30",
    "--max-samples=100",
    "--seed=42",
    "--verbosity=1",
  ]);
}

export function evaluateQuint(
  module: string,
  expressions: string[],
  timeoutMs?: number,
) {
  return runQuint(
    ["repl", "-q", "--backend=typescript", "-r", module, ...expressions],
    timeoutMs,
  );
}

export function quintLines(module: string, ...expressions: string[]) {
  return evaluateQuint(module, expressions).trim().split(/\r?\n/);
}
