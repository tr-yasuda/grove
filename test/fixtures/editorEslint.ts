import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const lintPath = "src/app.js";
export const savedLintSource = "// checked in\n";
export const lintDraft =
  '// checked in\nconst draftOnly = console.log("draft");\n';
export const lintConfig =
  'export default [{ files: ["src/**/*.js"], rules: { "no-unused-vars": "error", "no-console": "warn" } }];\n';

export const lintFixDraft =
  '// checked in\nvar draftOnly = console.log("draft")\n';
export const lintFixedDraft =
  '// checked in\nlet draftOnly = console.log("draft");\n';
export const lintLeadingBomDraft =
  '\uFEFFvar draftOnly = console.log("draft");\n';
export const lintLeadingBomFixed =
  '\uFEFFlet draftOnly = console.log("draft");\n';
export const lintBulkDraft = Array.from(
  { length: 1_001 },
  (_, index) => `let value${index} = ${index}\n// keep ${index}\n`,
).join("");
export const lintBookmarkDraft = "a\nb\nc\n//\nd\ne\nf\n";
export const lintBookmarkFixed = "A;\nB;\nC;\n//\nD;\nE;\nF;\n";
export const lintFixConfig = `
const capitalize = {
  meta: { fixable: "code" },
  create(context) {
    return {
      Identifier(node) {
        if (/^[a-f]$/.test(node.name))
          context.report({
            node, message: "Use capital letters.",
            fix: (fixer) => fixer.replaceText(node, node.name.toUpperCase()),
          });
      },
    };
  },
};
export default [{
  files: ["src/**/*.js"],
  plugins: { fixture: { rules: { capitalize } } },
  rules: {
    "no-unused-vars": "error",
    "no-console": "warn",
    "no-var": "error",
    semi: ["error", "always"],
    "fixture/capitalize": "error",
  },
}];
`;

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
const fix = process.argv.includes("--fix-dry-run");
assert.deepEqual(process.argv.slice(2), ["--stdin", "--stdin-filename", resolve("src/app.js"), "--format", "json", "--no-config-lookup", "--config", resolve("eslint.config.mjs"), ...(fix ? ["--fix-dry-run"] : [])]);
const source = readFileSync(0, "utf8");
assert.match(readFileSync("eslint.config.mjs", "utf8"), /no-unused-vars/);
const messages = /const draftOnly/.test(source) ? [
  { severity: 2, ruleId: "no-unused-vars", message: "'draftOnly' is assigned a value but never used.", line: 2, column: 7 },
  { severity: 1, ruleId: "no-console", message: "Unexpected console statement.", line: 2, column: 19 }
] : [];
let output;
const leading = source === ${JSON.stringify(lintLeadingBomDraft)};
if (fix && (source === ${JSON.stringify(lintFixDraft)} || leading)) {
  const line = leading ? 1 : 2;
  messages[0] = { severity: 2, ruleId: "no-unused-vars", message: "'draftOnly' is assigned a value but never used.", line, column: 5 };
  messages[1] = { severity: 1, ruleId: "no-console", message: "Unexpected console statement.", line, column: 17 };
  output = leading ? ${JSON.stringify(lintLeadingBomFixed)} : ${JSON.stringify(lintFixedDraft)};
} else if (fix && source === ${JSON.stringify(lintBookmarkDraft)}) {
  output = ${JSON.stringify(lintBookmarkFixed)};
} else if (fix && source.startsWith("let value0 = 0\\n// keep 0\\n")) {
  output = source.replace(/^let .+$/gm, "$&;");
}
process.stdout.write(JSON.stringify([{
  filePath: resolve(filename), messages, fatalErrorCount: 0, output,
}]));
process.exitCode = messages.length ? 1 : 0;
`),
    { mode: 0o700 },
  );
  return executable;
}
