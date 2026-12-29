import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { gradleDebugQuery } from "../src/modules/java/gradleDebugContract.ts";
import { readGradleDebugTarget } from "../src/modules/java/gradleDebugTarget.ts";

test("Gradle のテストレポートは作業ツリー内のクラス・メソッド・行だけを受け取る", () => {
  const query = {
    report: "app/build/test-results/test/TEST-example.金額.xml",
    reportVersion: "0".repeat(64),
    className: "example.金額",
    method: "負数を拒否する",
    line: 4,
  };
  expect(gradleDebugQuery.safeParse(query).success).toBe(true);
  for (const invalid of [
    { report: "../other.xml" },
    { report: ".git/results.xml" },
    { reportVersion: "unknown" },
    { className: "example.*" },
    { method: "amount[*]" },
    { line: 0 },
    { line: 1.5 },
    { executable: "/tmp/other" },
  ])
    expect(gradleDebugQuery.safeParse({ ...query, ...invalid }).success).toBe(
      false,
    );
});

test("作業ツリー内の Gradle タスクと保存したテストを確認し、差し替えと範囲外の行を拒否する", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-gradle-debug-target-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(cwd, { recursive: true, force: true });
  });
  const file = "app/src/test/java/example/AmountTest.java";
  const report = "app/build/test-results/test/TEST-example.AmountTest.xml";
  const reportContent = `<testsuite name="example.AmountTest">
    <testcase name="rejectsNegativeAmount" classname="example.AmountTest">
      <failure>java.lang.AssertionError
        at example.AmountTest.rejectsNegativeAmount(AmountTest.java:2)
      </failure>
    </testcase>
    <testcase name="acceptsPositiveAmount" classname="example.AmountTest"/>
  </testsuite>`;
  const source = "package example;\nclass AmountTest {\n}\n";
  await mkdir(dirname(join(cwd, file)), { recursive: true });
  await mkdir(dirname(join(cwd, report)), { recursive: true });
  await writeFile(join(cwd, "settings.gradle"), "include 'app'\n");
  await writeFile(join(cwd, "gradlew"), "");
  await chmod(join(cwd, "gradlew"), 0o755);
  await writeFile(join(cwd, file), source);
  await writeFile(join(cwd, report), reportContent);
  const query = {
    report,
    reportVersion: fileTextVersion(reportContent),
    className: "example.AmountTest",
    method: "rejectsNegativeAmount",
    line: 2,
  };
  const approved = await readGradleDebugTarget(cwd, query);
  expect(approved).toMatchObject({
    path: file,
    version: fileTextVersion(source),
    buildRoot: cwd,
    preview: {
      directory: join(cwd, "app"),
      executable: join(cwd, "gradlew"),
      task: "test",
    },
  });
  expect(approved?.stillPresent()).toBe(true);
  await expect(
    readGradleDebugTarget(cwd, { ...query, line: 5 }),
  ).resolves.toBeUndefined();
  await expect(
    readGradleDebugTarget(cwd, { ...query, report: "results.xml" }),
  ).resolves.toBeUndefined();
  await expect(
    readGradleDebugTarget(cwd, { ...query, className: "example.OtherTest" }),
  ).resolves.toBeUndefined();
  await expect(
    readGradleDebugTarget(cwd, { ...query, method: "acceptsPositiveAmount" }),
  ).resolves.toBeUndefined();
  await expect(
    readGradleDebugTarget(cwd, { ...query, method: "anotherMethod" }),
  ).resolves.toBeUndefined();
  await expect(
    readGradleDebugTarget(cwd, { ...query, line: 3 }),
  ).resolves.toBeUndefined();
  const empty = "<testsuite tests='0'/>";
  await writeFile(join(cwd, report), empty);
  await expect(
    readGradleDebugTarget(cwd, {
      ...query,
      reportVersion: fileTextVersion(empty),
    }),
  ).resolves.toBeUndefined();
  expect(approved?.stillPresent()).toBe(false);
  await expect(readGradleDebugTarget(cwd, query)).resolves.toBeUndefined();
  await writeFile(join(cwd, report), reportContent);
  await writeFile(join(cwd, "settings.gradle"), "include 'app', 'another'\n");
  expect((await readGradleDebugTarget(cwd, query))?.moduleVersion).not.toBe(
    approved?.moduleVersion,
  );
  expect(await readFile(join(cwd, file), "utf8")).toBe(source);
});

test("単一の Gradle プロジェクトはルートの実行ファイルを確認する", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-gradle-root-target-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(cwd, { recursive: true, force: true });
  });
  const report = "build/test-results/test/TEST-AmountTest.xml";
  const content =
    '<testsuite><testcase name="fails" classname="AmountTest"><error>at AmountTest.fails(AmountTest.java:1)</error></testcase></testsuite>';
  await mkdir(dirname(join(cwd, report)), { recursive: true });
  await mkdir(join(cwd, "src/test/java"), { recursive: true });
  await writeFile(join(cwd, report), content);
  await writeFile(
    join(cwd, "src/test/java/AmountTest.java"),
    "class AmountTest {}",
  );
  await writeFile(join(cwd, "build.gradle"), "");
  const query = {
    report,
    reportVersion: fileTextVersion(content),
    className: "AmountTest",
    method: "fails",
    line: 1,
  };
  vi.stubEnv("PATH", "");
  await expect(readGradleDebugTarget(cwd, query)).resolves.toBeUndefined();
  await writeFile(join(cwd, "gradlew"), "");
  await chmod(join(cwd, "gradlew"), 0o755);
  await expect(readGradleDebugTarget(cwd, query)).resolves.toMatchObject({
    path: "src/test/java/AmountTest.java",
    buildRoot: cwd,
    preview: { directory: cwd, executable: join(cwd, "gradlew"), task: "test" },
  });
});
