import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const vitestSource = `describe("請求 / Invoice", () => {
  test("送信 / sends invoice", () => {
    expect("draft").toBe("sent");
  });
  test("保留 / returns pending", () => {
    expect("settled").toBe("pending");
  });
});
`;

export function writeVitestJob(repo: string, beforeRun?: string) {
  const runner = fileURLToPath(
    new URL("vitest.mjs", import.meta.resolve("vitest/package.json")),
  );
  const command = [process.execPath, runner]
    .map(
      (path) => "'" + path.replaceAll("'", "'\\''").replaceAll("$", "$$") + "'",
    )
    .join(" ");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.vitest/\n");
  const recipe = beforeRun ? `\t@${beforeRun}\n` : "";
  writeFileSync(join(repo, "Makefile"), `test:\n${recipe}\t@${command} run\n`);
  writeFileSync(join(repo, "invoice.test.ts"), vitestSource);
  writeFileSync(
    join(repo, "vitest.config.mjs"),
    `export default { test: { globals: true, reporters: [["json", { stdout: true }]], includeTaskLocation: true } };\n`,
  );
}
