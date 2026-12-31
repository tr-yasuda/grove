import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { scanSpringBeans } from "../src/modules/java/springBeans/parse.ts";

test.skipIf(process.platform === "win32").each([
  ["対応する JVM では一度だけ解析する", true, true, ["fast"]],
  [
    "起動オプションを拒否する JVM では通常の設定で解析する",
    false,
    true,
    ["fast", "probe", "normal"],
  ],
  ["解析自体の失敗を別の設定で再実行しない", true, false, ["fast", "probe"]],
] as const)("%s", async (_label, supported, success, calls) => {
  const directory = await mkdtemp(join(tmpdir(), "grove-spring-launcher-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });
  const log = join(directory, "calls");
  await writeFile(
    join(directory, "java"),
    `#!${process.execPath}
 const fast = process.argv.includes("-XX:TieredStopAtLevel=1");
 const probe = process.argv.includes("-version");
 require("node:fs").appendFileSync(${JSON.stringify(log)}, (probe ? "probe" : fast ? "fast" : "normal")+"\\n");
 if (fast && !${supported}) process.exitCode = 1;
 else if (!probe && !${success}) process.exitCode = 2;
 else if (!probe) console.log("no-injection");
 `,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", directory);
  const scan = scanSpringBeans(
    [
      {
        path: "Demo.java",
        version: "v1",
        fileName: "Demo.java",
        content: "class Demo {}",
      },
    ],
    0,
    0,
    new AbortController().signal,
  );
  const outcome = await scan.then(
    (result) => result.kind,
    (error: Error) => error.message.split("\n")[0],
  );
  expect(outcome).toBe(
    success
      ? "no-injection"
      : "Java の解析に失敗しました。JDK と対象ファイルを確認してください。",
  );
  expect((await readFile(log, "utf8")).trim().split("\n")).toEqual(calls);
});
