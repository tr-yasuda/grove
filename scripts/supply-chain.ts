// Before bootstrap, verify repository-specific pins without third-party code.
// pnpm enforces the resolution, package trust, integrity and build policies.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
const read = (path: string) => readFileSync(path, "utf8");
const manifest = JSON.parse(read("package.json"));
const exactVersion = /^\d+\.\d+\.\d+$/;
assert.match(manifest.engines.pnpm, exactVersion);
assert.equal(
  manifest.packageManager,
  "pnpm@11.29.1+sha512.c13adfdbf6ba9addb9714ca4dc9538819d49c16ed3f142ff1d509c259df825378f6884aa6c673b0c67ded5d08e7ca5e052393a4d638f72ef3981472989836c73",
  "Review pnpm version and SHA512 before bootstrap",
);
assert.equal(
  manifest.packageManager.split("+")[0],
  "pnpm@" + manifest.engines.pnpm,
);
for (const group of [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]) {
  for (const [name, version] of Object.entries(manifest[group] ?? {}))
    assert(
      typeof version === "string" && exactVersion.test(version),
      name + " needs an exact version",
    );
}
assert(
  !existsSync(".npmrc"),
  "Use pnpm-workspace.yaml for registry configuration",
);
function checkActions() {
  // Deliberately support only plain block keys and single-line action refs.
  // Reject nonstandard forms instead of treating a partial YAML parser as safe.
  const workflows = readdirSync(".github/workflows").filter((name) =>
    /\.ya?ml$/i.test(name),
  );
  assert(workflows.length, "No workflows found");
  for (const name of workflows) {
    let actions = 0;
    for (const [index, line] of read(`.github/workflows/${name}`)
      .split(/\r?\n/)
      .entries()) {
      if (/^\s*#/.test(line)) continue;
      if (!/\buses\b/i.test(line) && !/\\(?:x|u|U)/.test(line)) continue;
      assert(
        /^\s*(?:-\s+)?uses:\s+(['"]?)[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40}\1(?:\s+#.*)?\s*$/i.test(
          line,
        ),
        `${name}:${index + 1} use one full commit SHA per uses line`,
      );
      actions++;
    }
    assert(actions, `${name} has no pinned action references`);
  }
}
checkActions();
