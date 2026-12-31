import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { LocalJob } from "./LocalJob.ts";
import { availableJobs } from "./jobs.ts";
import { decodeJobResult } from "./jobResult.ts";

it.skipIf(process.platform === "win32")(
  "Maven の依存ツリーは選択した POM でだけ実行し、ログを混ぜず履歴から競合を読める",
  async ({ onTestFinished }) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-maven-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(
      join(cwd, "pom.xml"),
      "<project><modelVersion>4.0.0</modelVersion><groupId>dev</groupId><artifactId>root</artifactId><version>1</version></project>",
    );
    writeFileSync(
      join(cwd, "mvnw"),
      `#!/bin/sh
set -eu
for arg in "$@";do
  case "$arg" in
    -DoutputFile=*) out=\${arg#*=};;
  esac
done
test "$MAVEN_BASEDIR" = "$PWD"
printf '%s' "$out" > location
echo '[INFO] fake:module:jar:1'
echo '[WARNING] The POM for dev:missing:jar:1 is missing, no dependency information available' >&2
cat > "$out" <<'TREE'
dev:root:jar:1
+- dev:first:jar:1:compile
|  \\- dev:tool:jar:1:compile
\\- dev:other:jar:1:test
   \\- (dev:tool:jar:2:test - omitted for conflict with 1)
TREE
`,
      { mode: 0o755 },
    );
    const selection = (await availableJobs(cwd)).find(
      (job) => job.mavenDependencies,
    );
    expect(selection?.command).toContain("maven-dependency-plugin:3.10.0:tree");
    if (!selection) throw Error("依存ツリーがありません");
    const task = new LocalJob(
      cwd,
      selection.key,
      () => {},
      selection.moduleVersion,
    );
    await task.run(
      async () => {},
      () => undefined,
    );
    expect(existsSync(readFileSync(join(cwd, "location"), "utf8"))).toBe(false);
    const result = decodeJobResult(
      JSON.stringify({ ...task.evidence("a".repeat(40)), state: "completed" }),
    );
    expect(result?.mavenDependencies).toMatchObject({
      kind: "tree",
      warning: true,
      tree: {
        root: "dev:root:jar:1",
        nodes: [
          { artifactId: "first" },
          { artifactId: "tool", version: "1" },
          { artifactId: "other" },
          {
            artifactId: "tool",
            version: "2",
            omitted: "conflict",
            winner: "1",
          },
        ],
      },
    });
  },
);

it.skipIf(process.platform === "win32")(
  "親 POM が依存プラグインの出力を既存ファイルへ向けているときは起動前に止める",
  async ({ onTestFinished }) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-maven-config-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    const model =
      "<modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>base</artifactId><version>1</version>";
    writeFileSync(
      join(cwd, "pom.xml"),
      "<project>" +
        model +
        "<parent><groupId>demo</groupId><artifactId>parent</artifactId><version>1</version><relativePath>parent.xml</relativePath></parent></project>",
    );
    writeFileSync(
      join(cwd, "parent.xml"),
      "<project>" +
        model.replace("base", "parent") +
        "<packaging>pom</packaging><build><plugins><plugin><artifactId>maven-dependency-plugin</artifactId><configuration><outputFile>notes.txt</outputFile></configuration></plugin></plugins></build></project>",
    );
    writeFileSync(join(cwd, "notes.txt"), "draft");
    writeFileSync(join(cwd, "mvnw"), "#!/bin/sh\necho replaced > notes.txt\n", {
      mode: 0o755,
    });
    const job = (await availableJobs(cwd)).find((job) => job.mavenDependencies);
    if (!job) throw Error("依存ツリーがありません");
    const task = new LocalJob(cwd, job.key, () => {}, job.moduleVersion);
    await expect(
      task.run(
        async () => {},
        () => undefined,
      ),
    ).rejects.toThrow(/outputFile/);
    expect(readFileSync(join(cwd, "notes.txt"), "utf8")).toBe("draft");
  },
);

it("ルートの POM を差し替えても再確認用のキーを保ち、古い版では Maven を起動しない", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "grove-maven-key-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const pom = join(cwd, "pom.xml");
  writeFileSync(pom, "<project/>");
  const selected = (await availableJobs(cwd)).find(
    (job) => job.mavenDependencies,
  );
  if (!selected) throw Error("依存ツリーがありません");
  writeFileSync(pom, "<project><modelVersion>4.0.0</modelVersion></project>");
  const replacement = (await availableJobs(cwd)).find(
    (job) => job.mavenDependencies,
  );
  expect(replacement?.key).toBe(selected.key);
  expect(replacement?.moduleVersion).not.toBe(selected.moduleVersion);
  const old = new LocalJob(cwd, selected.key, () => {}, selected.moduleVersion);
  await expect(old.findSelectedTask()).rejects.toThrow(/定義が変更/);
});

it.each([
  ["ログ出力", "-l\nnotes.txt", ""],
  ["別 POM", "--file=other.xml", ""],
  ["絞り込み", "-Dincludes=dev:tool", ""],
  ["競合の省略", "", "<configuration><verbose>false</verbose></configuration>"],
  [
    "部分出力",
    "",
    "<configuration><includes><include>a:b</include></includes></configuration>",
  ],
  [
    "実行 ID の置換",
    "",
    "<executions><execution><id>${goalId}</id><configuration><outputFile>notes.txt</outputFile></configuration></execution></executions>",
  ],
])(
  "別の出力や不完全な結果を生む設定を起動前に検出する（%s）",
  async (_name, config, settings) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-maven-options-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, ".mvn"));
    writeFileSync(join(cwd, ".mvn/maven.config"), config);
    writeFileSync(
      join(cwd, "pom.xml"),
      "<project><modelVersion>4.0.0</modelVersion><build><plugins><plugin><artifactId>maven-dependency-plugin</artifactId>" +
        settings +
        "</plugin></plugins></build></project>",
    );
    const job = (await availableJobs(cwd)).find((job) => job.mavenDependencies);
    if (!job) throw Error("依存ツリーがありません");
    const task = new LocalJob(cwd, job.key, () => {}, job.moduleVersion);
    await expect(task.findSelectedTask()).rejects.toThrow(
      /maven.config|maven-dependency-plugin/,
    );
  },
);

it.skipIf(process.platform === "win32").each([
  ["", 0, "unavailable"],
  ["dev:root:jar:1\\n+- broken", 0, "invalid"],
  ["dev:root:jar:1", 1, "unavailable"],
] as const)(
  "出力が %s で終了コードが %d のとき成功扱いせず一時ファイルを片付ける",
  async (output, code, kind) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-maven-failure-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, ".mvn"));
    writeFileSync(join(cwd, ".mvn/maven.config"), "-B\n-Pdev\n");
    writeFileSync(
      join(cwd, "pom.xml"),
      "<project><modelVersion>4.0.0</modelVersion></project>",
    );
    writeFileSync(
      join(cwd, "mvnw"),
      `#!/bin/sh
set -eu
for arg in "$@"; do
 case "$arg" in -DoutputFile=*) out=\${arg#*=};; esac
done
test "$MAVEN_BASEDIR" = "$PWD"
printf '%s' "$out" > location
printf '%b' '${output}' > "$out"
exit ${code}
`,
      { mode: 0o755 },
    );
    const job = (await availableJobs(cwd)).find((job) => job.mavenDependencies);
    if (!job) throw Error("依存ツリーがありません");
    const task = new LocalJob(cwd, job.key, () => {}, job.moduleVersion);
    await expect(
      task.run(
        async () => {},
        () => undefined,
      ),
    ).rejects.toThrow(
      code === 0 ? /依存ツリーを取得できません/ : /タスクが失敗しました（1）/,
    );
    expect(task.evidence("a".repeat(40))?.mavenDependencies).toEqual({ kind });
    expect(existsSync(readFileSync(join(cwd, "location"), "utf8"))).toBe(false);
  },
);

it("JVM 設定が依存ツリーから一部の枝を落とす場合は起動前に止める", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "grove-maven-jvm-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".mvn"));
  writeFileSync(
    join(cwd, ".mvn/jvm.config"),
    "-Xmx256m\n-Dincludes=review:first",
  );
  writeFileSync(
    join(cwd, "pom.xml"),
    "<project><modelVersion>4.0.0</modelVersion></project>",
  );
  const job = (await availableJobs(cwd)).find((job) => job.mavenDependencies);
  if (!job) throw Error("依存ツリーがありません");
  const task = new LocalJob(cwd, job.key, () => {}, job.moduleVersion);
  await expect(task.findSelectedTask()).rejects.toThrow(/jvm.config/);
});
