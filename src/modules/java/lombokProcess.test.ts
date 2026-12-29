import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readExactBytes } from "../git/files.ts";
import { readLombokJar, runDelombok } from "./lombokProcess.ts";

vi.mock("../git/files.ts", { spy: true });

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "grove-lombok-process-"));
});
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { force: true, recursive: true });
});

it("絶対パスで指定された公式 JAR だけを受け付ける", async () => {
  vi.stubEnv("GROVE_LOMBOK_JAR", undefined);
  expect(await readLombokJar()).toEqual({
    kind: "jarMissing",
    version: "1.18.48",
  });
  vi.stubEnv("GROVE_LOMBOK_JAR", "local/lombok.jar");
  expect(await readLombokJar()).toMatchObject({ kind: "jarMissing" });
  vi.stubEnv("GROVE_LOMBOK_JAR", directory);
  expect(await readLombokJar()).toMatchObject({ kind: "jarInvalid" });
  const jar = join(directory, "lombok.jar");
  vi.stubEnv("GROVE_LOMBOK_JAR", jar);
  expect(await readLombokJar()).toMatchObject({ kind: "jarInvalid" });
  await writeFile(jar, "jar");
  expect(await readLombokJar()).toMatchObject({ kind: "jarInvalid" });
  await writeFile(jar, Buffer.alloc(2_055_065));
  expect(await readLombokJar()).toMatchObject({ kind: "jarInvalid" });
  vi.mocked(readExactBytes).mockImplementationOnce(
    async (_file, _size, onEarlyEnd) => {
      throw onEarlyEnd();
    },
  );
  expect(await readLombokJar()).toMatchObject({ kind: "jarInvalid" });
});

it("隔離したクラスパスで処理し、成功コードでも標準エラーがある出力は表示しない", async () => {
  const runner = join(directory, "java");
  const run = () =>
    runDelombok(
      runner,
      directory,
      "tree/Product.java",
      new AbortController().signal,
    );
  vi.stubEnv("JAVA_TOOL_OPTIONS", "ignored-option");
  vi.stubEnv("CLASSPATH", "ignored-classpath");
  await mkdir(join(directory, "empty"));
  await writeFile(
    runner,
    `#!/bin/sh
[ -z "$JAVA_TOOL_OPTIONS$CLASSPATH" ] || exit 1
[ -d empty ] || exit 1
for arg in "$@"; do printf '%s\\n' "$arg"; done
`,
    { mode: 0o700 },
  );
  const result = await run();
  expect(result).toEqual({
    kind: "output",
    stdout: expect.stringMatching(
      /--classpath=lombok.jar\n--sourcepath=empty\n--module-path=empty\ntree\/Product.java\n/,
    ),
  });
  await writeFile(
    runner,
    "#!/bin/sh\nprintf 'partial source'\nprintf 'diagnostic' >&2\n",
  );
  expect(await run()).toEqual({ kind: "diagnostics" });
  await writeFile(runner, "#!/bin/sh\nexit 1\n");
  expect(await run()).toEqual({ kind: "failed" });
  await rm(runner);
  expect(await run()).toEqual({ kind: "jdk" });
});

it("取り消された JVM の実行から成功した結果を返さない", async () => {
  const runner = join(directory, "java");
  await writeFile(runner, "#!/bin/sh\nwhile :; do :; done\n", { mode: 0o700 });
  const controller = new AbortController();
  const run = runDelombok(
    runner,
    directory,
    "tree/Product.java",
    controller.signal,
  );
  controller.abort();
  await expect(run).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    runDelombok(runner, directory, "tree/Product.java", controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("JDK が報告する Lombok 自身の既知の警告だけなら生成結果を返す", async () => {
  const runner = join(directory, "java");
  const warning = [
    "WARNING: A terminally deprecated method in sun.misc.Unsafe has been called",
    "WARNING: sun.misc.Unsafe::objectFieldOffset has been called by lombok.permit.Permit",
    "WARNING: Please consider reporting this to the maintainers of class lombok.permit.Permit",
    "WARNING: sun.misc.Unsafe::objectFieldOffset will be removed in a future release",
    "",
  ].join("\n");
  async function run(stderr: string) {
    await writeFile(
      runner,
      `#!/bin/sh\nprintf 'generated source'\nprintf '%s' '${stderr}' >&2\n`,
      { mode: 0o700 },
    );
    return runDelombok(
      runner,
      directory,
      "tree/Product.java",
      new AbortController().signal,
    );
  }
  expect(await run(warning)).toEqual({
    kind: "output",
    stdout: "generated source",
  });
  expect(
    await run(`${warning}Product.java:2: error: cannot find symbol\n`),
  ).toEqual({ kind: "diagnostics" });
  expect(
    await run(warning.replaceAll("lombok.permit.Permit", "other.Loader")),
  ).toEqual({ kind: "diagnostics" });
});

it.each([
  [4 * 1024 * 1024, "output"],
  [4 * 1024 * 1024 + 1, "failed"],
] as const)(
  "生成出力を 4 MiB まで受け取り、超過時は本文を返さない（%i バイト）",
  async (bytes, kind) => {
    const runner = join(directory, "java");
    await writeFile(
      runner,
      `#!/bin/sh
printf '%${bytes}s' x
`,
      { mode: 0o700 },
    );
    const result = await runDelombok(
      runner,
      directory,
      "tree/Product.java",
      new AbortController().signal,
    );
    expect(result.kind).toBe(kind);
    expect("stdout" in result ? result.stdout.length : undefined).toBe(
      kind === "output" ? bytes : undefined,
    );
  },
);
