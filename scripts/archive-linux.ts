import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import manifest from "../package.json" with { type: "json" };

const tag = process.argv[2];
if (tag && tag !== `v${manifest.version}`)
  throw Error(`タグ ${tag} と package.json の版が一致しません。`);
if (process.platform !== "linux" || process.arch !== "x64")
  throw Error("Linux x64 で実行してください。");

const directory = `grove-${manifest.version}-x64`;
const archive = `grove-${manifest.version}-linux-x64.tar.gz`;
const cwd = "release/assets";
mkdirSync(cwd);
execFileSync("tar", ["-czf", archive, "-C", "..", directory], { cwd });
writeFileSync(
  `${cwd}/SHA256SUMS`,
  execFileSync("sha256sum", [archive], { cwd }),
);
