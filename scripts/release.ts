import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function versionAt(ref: string): string {
  const { version } = JSON.parse(git("show", ref + ":package.json"));
  if (typeof version !== "string" || !stable.test(version))
    throw Error("package.json の版は major.minor.patch で指定してください。");
  return version;
}

function nextRelease(version: string) {
  const tag = "v" + version;
  const range = tag + "..HEAD";
  const subjects = git("log", "--first-parent", "--format=%s", range);
  if (!subjects) throw Error("前回のタグ以降に変更がありません。");
  const messages = git("log", "--first-parent", "--format=%B", range);
  const [major, minor, patch] = version.split(".").map(Number);
  const breaking = /^\w+(?:\([^)]+\))?!: |^BREAKING[ -]CHANGE: /m.test(
    messages,
  );
  const feature = /^feat(?:\([^)]+\))?: /m.test(subjects);
  const next = breaking
    ? [major + 1, 0, 0]
    : feature
      ? [major, minor + 1, 0]
      : [major, minor, patch + 1];
  return { version: next.join("."), subjects };
}

function updateManifest(version: string) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  writeFileSync(
    "package.json",
    JSON.stringify({ ...manifest, version }, null, 2) + "\n",
  );
}

function prepare() {
  if (git("status", "--porcelain")) throw Error("未コミットの変更があります。");
  const { version, subjects } = nextRelease(versionAt("HEAD"));
  const previous = existsSync("CHANGELOG.md")
    ? readFileSync("CHANGELOG.md", "utf8")
    : "";
  const entries = subjects
    .split("\n")
    .map((subject) => "- " + subject)
    .join("\n");
  writeFileSync(
    "CHANGELOG.md",
    ("## v" + version + "\n\n" + entries + "\n\n" + previous).trimEnd() + "\n",
  );
  updateManifest(version);
  process.stdout.write("v" + version + "\n");
}

function plan() {
  const version = versionAt("HEAD");
  const previous = versionAt("HEAD^");
  if (version === previous) return "dev-" + git("rev-parse", "HEAD");
  const before = previous.split(".").map(BigInt);
  const after = version.split(".").map(BigInt);
  const changed = after.findIndex((value, index) => value !== before[index]);
  if (after[changed] < before[changed])
    throw Error("以前の版に戻すことはできません。");
  const tag = "v" + version;
  if (!git("show", "HEAD:CHANGELOG.md").startsWith("## " + tag + "\n"))
    throw Error("CHANGELOG.md の先頭に対象の版がありません。");
  return tag;
}

switch (process.argv[2]) {
  case "prepare":
    prepare();
    break;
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
    throw Error("prepare、plan または stamp を指定してください。");
}
