import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const lintPath = "src/app.js";
export const savedLintSource = "// checked in\n";
export const lintDraft =
  '// checked in\nconst draftOnly = console.log("draft");\n';
export const lintConfig =
  'export default [{ files: ["src/**/*.js"], rules: { "no-unused-vars": "error", "no-console": "warn" } }];\n';

export async function installEslintFixture(cwd: string, script?: string) {
  const bin = join(cwd, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const executable = join(bin, "eslint");
  const actual = process.env.GROVE_TEST_ESLINT_CLI;
  await writeFile(
    executable,
    script ??
      (actual
        ? `#!${process.execPath}
import { spawnSync } from "node:child_process";
const eslint = spawnSync(process.execPath, [${JSON.stringify(actual)}, ...process.argv.slice(2)], {
  stdio: "inherit"
});
if (eslint.error) throw eslint.error;
process.exitCode = eslint.status ?? 2;
`
        : `#!${process.execPath}
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const filename = process.argv[4];
assert.deepEqual(process.argv.slice(2), ["--stdin", "--stdin-filename", resolve("src/app.js"), "--format", "json", "--no-config-lookup", "--config", resolve("eslint.config.mjs")]);
const source = readFileSync(0, "utf8");
assert.match(readFileSync("eslint.config.mjs", "utf8"), /no-unused-vars/);
const messages = /const draftOnly/.test(source) ? [
  { severity: 2, ruleId: "no-unused-vars", message: "'draftOnly' is assigned a value but never used.", line: 2, column: 7 },
  { severity: 1, ruleId: "no-console", message: "Unexpected console statement.", line: 2, column: 19 }
] : [];
process.stdout.write(JSON.stringify([{ filePath: resolve(filename), messages }]));
process.exitCode = messages.length ? 1 : 0;
`),
    { mode: 0o700 },
  );
  return executable;
}
