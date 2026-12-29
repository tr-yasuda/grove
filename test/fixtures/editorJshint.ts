import { chmod, cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const jshintPath = "src/demo.js";
export const jshintSaved = "var saved = true;\n";
export const jshintDraft = "missing();";
export const jshintConfig = '{"undef":true}\n';

export async function installJshintFixture(directory: string) {
  const modules = join(directory, "node_modules");
  const installed = join(modules, "jshint");
  const bin = join(installed, "bin");
  const executable = join(bin, "jshint");
  const realModules = process.env.GROVE_TEST_JSHINT_MODULES;
  if (realModules) {
    await cp(realModules, modules, { recursive: true, verbatimSymlinks: true });
    await chmod(executable, 0o755);
    return executable;
  }
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(installed, "package.json"),
    '{"name":"jshint","version":"2.13.6","bin":{"jshint":"./bin/jshint"}}',
  );
  await writeFile(
    executable,
    `#!${process.execPath}
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const file = option("--filename");
assert.equal(resolve(file), resolve(${JSON.stringify(jshintPath)}));
assert.equal(args.at(-1), "-");
const config = JSON.parse(readFileSync(option("--config"), "utf8"));
const { reporter } = require(option("--reporter"));
const ignored = readFileSync(resolve(option("--exclude-path")), "utf8")
  .split("\\n")
  .some((line) => line && resolve(dirname(option("--exclude-path")), line) === resolve(file));
const text = readFileSync(0, "utf8");
const lines = text.split(/\\r\\n|[\\r\\n]/);
const results = [];
for (const [index, value] of lines.entries()) {
  const character = value.indexOf("missing");
  if (character < 0 || !config.undef || config.globals?.missing) continue;
  results.push({
    file,
    error: {
      code: "W117",
      reason: "'missing' is not defined.",
      line: index + 1,
      character: character + (value.includes("\\t") ? 4 : 1),
      scope: "(main)",
    },
  });
}
reporter(ignored ? [] : results, ignored ? [] : [{ file }]);
process.exitCode = !ignored && results.length ? 2 : 0;
`,
    { mode: 0o700 },
  );
  return executable;
}
