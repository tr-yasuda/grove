import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function versionAt(ref: string): string {
  const { version } = JSON.parse(git("show", ref + ":package.json"));
  if (typeof version !== "string" || !stable.test(version))
    throw Error("package.json の版は major.minor.patch で指定してください。");
  return version;
}

function updateManifest(version: string) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  writeFileSync(
    "package.json",
    JSON.stringify({ ...manifest, version }, null, 2) + "\n",
  );
}

function plan() {
  const version = versionAt("HEAD");
  const previous = versionAt("HEAD^");
  const manifest = JSON.parse(
    git("show", "HEAD:.release-please-manifest.json"),
  );
  if (manifest["."] !== version)
    throw Error(
      ".release-please-manifest.json と package.json の版が一致しません。",
    );
  if (version === previous) return "dev-" + git("rev-parse", "HEAD");
  const before = previous.split(".").map(BigInt);
  const after = version.split(".").map(BigInt);
  const changed = after.findIndex((value, index) => value !== before[index]);
  if (after[changed] < before[changed])
    throw Error("以前の版に戻すことはできません。");
  const tag = "v" + version;
  if (
    git("show", "HEAD:CHANGELOG.md")
      .split("\n")
      .find((line) => line.startsWith("## "))
      ?.split(" ")[1] !== version
  )
    throw Error("CHANGELOG.md の先頭に対象の版がありません。");
  return tag;
}

switch (process.argv[2]) {
  case "plan":
    process.stdout.write(plan() + "\n");
    break;
  case "stamp": {
    const tag = plan();
    if (tag.startsWith("dev-"))
      updateManifest(versionAt("HEAD") + "-dev.g" + tag.slice(4));
    break;
  }
  default:
    throw Error("plan または stamp を指定してください。");
}
