// Linux x64 release digest from the upstream leanprover/lean4 release metadata.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
assert.equal(process.argv.length, 3, "Provide a new directory for Lean");
const target = resolve(process.argv[2]);
const version = readFileSync(
  new URL("../lean-toolchain", import.meta.url),
  "utf8",
).trim();
assert.equal(version, "leanprover/lean4:v4.24.0");
const tmp = mkdtempSync(join(tmpdir(), "grove-lean-"));
try {
  const file = process.env.LEAN_ARCHIVE || join(tmp, "lean.tar.zst");
  if (!process.env.LEAN_ARCHIVE)
    execFileSync("curl", [
      "--proto",
      "=https",
      "--proto-redir",
      "=https",
      "-fsSL",
      "--max-time",
      "300",
      "--retry",
      "2",
      "-o",
      file,
      "https://github.com/leanprover/lean4/releases/download/v4.24.0/lean-4.24.0-linux.tar.zst",
    ]);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  assert.equal(
    hash.digest("hex"),
    "b14f5e5159219dd1a1956c3b806813319f5e94ccd5bdfd56f54520609a5bb5ec",
    "Unexpected Lean archive",
  );
  mkdirSync(target);
  execFileSync("tar", [
    "--zstd",
    "--no-same-owner",
    "--strip-components=1",
    "-xf",
    file,
    "-C",
    target,
  ]);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
