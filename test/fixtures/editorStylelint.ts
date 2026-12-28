import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const stylelintPath = "src/app.css";
export const stylelintSaved = "/* saved */\n";
export const stylelintDraft = ".draft { color: #GGG; }\n";
export const stylelintConfig = '{"rules":{"color-no-invalid-hex":true}}\n';

export async function installStylelintFixture(
  directory: string,
  script?: string,
) {
  const installed = join(directory, "node_modules", "stylelint");
  const bin = join(installed, "bin");
  const executable = join(bin, "stylelint.mjs");
  const actual = process.env.GROVE_TEST_STYLELINT_CLI;
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(installed, "package.json"),
    actual
      ? await readFile(join(dirname(dirname(actual)), "package.json"))
      : '{"name":"stylelint","version":"18.1.0","bin":{"stylelint":"bin/stylelint.mjs"}}',
  );
  await writeFile(
    executable,
    script ??
      (actual
        ? `#!${process.execPath}
import { spawn } from "node:child_process";
spawn(process.execPath, [${JSON.stringify(actual)}, ...process.argv.slice(2)], {
  stdio: "inherit",
}).on("exit", (code) => { process.exitCode = code ?? 1; });
`
        : `#!${process.execPath}
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const args = process.argv.slice(2);
const source = resolve(${JSON.stringify(stylelintPath)});
const configFile = process.env.GROVE_STYLELINT_CONFIG_FILE ?? args[6];
assert.deepEqual(args.slice(0, 6), ["--stdin", "--stdin-filename", source, "--formatter", "json", "--config"]);
assert.equal(dirname(configFile), process.cwd());
if (process.env.GROVE_STYLELINT_CONFIG_FILE) {
  assert.ok([".mts", ".mjs"].some((extension) => args[6].endsWith("stylelintConfigGuard" + extension)));
  assert.deepEqual(args.slice(7, 9), ["--config-basedir", dirname(configFile)]);
}
const css = readFileSync(0, "utf8");
let config;
try {
  const body = readFileSync(configFile, "utf8");
  const codeConfig = [".js", ".mjs", ".cjs", ".ts"].some((extension) => configFile.endsWith(extension));
  config = JSON.parse(codeConfig ? body.replace(/^export default /, "").trim().replace(/;$/, "") : body);
  if (configFile.endsWith("/package.json")) config = config.stylelint;
  if (!config || config.extends) throw new Error("Missing extended configuration");
} catch {
  config = undefined;
  process.stderr.write("Invalid configuration");
  process.exitCode = 78;
}
if (config) {
  const warnings = [];
  const autofixed = config.fix === true && /#ffffff/.test(css);
  if (autofixed) process.stdout.write(css.replace("#ffffff", "#fff"));
  for (const [rule, pattern, column, text] of [
    ["color-no-invalid-hex", /#GGG/, 17, "Unexpected invalid hex color"],
    ["block-no-empty", /\\{\\}/, 8, "Unexpected empty block"],
  ]) {
    const setting = config.rules[rule];
    if (setting && pattern.test(css)) {
      const severity = Array.isArray(setting) ? setting[1].severity : "error";
      warnings.push({ line: 2, column, rule, severity, text: text + " (" + rule + ")" });
    }
  }
  const ignored = config.ignoreFiles?.includes(${JSON.stringify(stylelintPath)}) ?? false;
  const ignoreFile = resolve(".stylelintignore");
  const empty = existsSync(ignoreFile) &&
    readFileSync(ignoreFile, "utf8").trim() === ${JSON.stringify(stylelintPath)};
  process.stderr.write(JSON.stringify(empty ? [] : [{
    source, warnings: ignored ? [] : warnings, ignored, autofixed,
  }]));
  process.exitCode = !empty && !ignored && warnings.some((warning) => warning.severity === "error") ? 2 : 0;
}
`),
    { mode: 0o700 },
  );
  return executable;
}
