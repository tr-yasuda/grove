import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { availableWorktreeJobs, findWorktreeJob } from "./jobs.ts";

function worktree({ onTestFinished }: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "grove-jobs-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  function write(path: string, content: string, mode = 0o644) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { mode });
  }
  return { root, write };
}

it("ビルド定義ごとに対応するタスクを一覧に出し、実行先は定義のあるモジュールにする", async (context) => {
  const { root, write } = worktree(context);
  write("mvnw", "#!/bin/sh\n", 0o755);
  write("pom.xml", "<project/>");
  write("modules/maven/pom.xml", "<project/>");
  write("modules/ant/build.xml", "<project/>");
  write("modules/rust/Cargo.toml", "[package]\nname = 'example'\n");
  write("modules/go/go.mod", "module example.invalid/app\n");
  write("modules/docker/Dockerfile", "FROM scratch\n");
  write("modules/compose/compose.yaml", "services: {}\n");
  write("modules/python/pyproject.toml", "[tool.pytest.ini_options]\n");
  write("modules/cmake/CMakeLists.txt", "project(example)\n");

  const tasks = await availableWorktreeJobs(root);
  const expected = [
    [
      undefined,
      "Maven",
      [
        "./mvnw compile",
        "./mvnw test",
        "./mvnw package",
        "./mvnw verify",
        "./mvnw -B -o -N -ntp --file pom.xml org.apache.maven.plugins:maven-dependency-plugin:3.10.0:tree -Dverbose -Dtokens=standard -DoutputType=text",
      ],
    ],
    [
      "modules/maven",
      "Maven",
      [
        "../../mvnw compile",
        "../../mvnw test",
        "../../mvnw package",
        "../../mvnw verify",
        "../../mvnw -B -o -N -ntp --file pom.xml org.apache.maven.plugins:maven-dependency-plugin:3.10.0:tree -Dverbose -Dtokens=standard -DoutputType=text",
      ],
    ],
    ["modules/ant", "Ant", ["ant -projecthelp", "ant compile", "ant test"]],
    [
      "modules/rust",
      "Cargo",
      ["cargo check", "cargo test", "cargo clippy", "cargo build"],
    ],
    ["modules/go", "Go", ["go test ./...", "go vet ./...", "go build ./..."]],
    ["modules/docker", "Docker", ["docker build ."]],
    [
      "modules/compose",
      "Docker Compose",
      [
        "docker compose config --quiet",
        "docker compose build",
        "docker compose ps",
      ],
    ],
    [
      "modules/python",
      "Python",
      ["python3 -m pytest", "python3 -m unittest discover"],
    ],
    ["modules/cmake", "CMake", ["cmake -S . -B build", "cmake --build build"]],
  ] as const;
  expect(tasks).toHaveLength(
    expected.flatMap(([, , commands]) => [...commands]).length,
  );
  for (const [modulePath, group, commands] of expected) {
    const matching = tasks.filter(
      (task) => task.modulePath === modulePath && task.group === group,
    );
    expect(matching.map(({ command }) => command)).toEqual(commands);
    const task = await findWorktreeJob(root, matching[0].key);
    expect(task).toMatchObject({
      cwd: modulePath ? join(root, modulePath) : root,
      command: commands[0],
    });
  }
  expect(new Set(tasks.map(({ key }) => key)).size).toBe(tasks.length);
});

it("最寄りの Node 設定を使い、サポート外の指定やスクリプトは選択肢に出さない", async (context) => {
  const { root, write } = worktree(context);
  const manifest = JSON.stringify({
    scripts: {
      "test:unit": "node --test",
      "--test": "unexpected",
      malformed: 1,
    },
  });
  write("package.json", JSON.stringify({ scripts: { build: "tsc" } }));
  write("tsconfig.json", "{}");
  write("package-lock.json", "{}");
  for (const module of [
    "browser",
    "server",
    "legacy",
    "modern",
    "override",
    "blocked",
    "malformed",
  ])
    write(`packages/${module}/package.json`, manifest);
  write("packages/browser/yarn.lock", "");
  write("packages/server/pnpm-workspace.yaml", "packages: []\n");
  write("packages/legacy/bun.lockb", "");
  write("packages/modern/bun.lock", "");
  write(
    "packages/override/package.json",
    JSON.stringify({
      packageManager: "npm@11.2.0",
      scripts: { build: "node build.mjs" },
    }),
  );
  write("packages/override/pnpm-lock.yaml", "");
  write(
    "packages/blocked/package.json",
    JSON.stringify({ packageManager: 1, scripts: { test: "node --test" } }),
  );
  write(
    "packages/malformed/package.json",
    JSON.stringify({ scripts: ["node --test"] }),
  );
  write("packages/bad\tpath/Makefile", "all:\n");

  const tasks = await availableWorktreeJobs(root);
  expect(
    tasks.map(({ modulePath, command, script }) => [
      modulePath,
      command,
      script,
    ]),
  ).toEqual([
    [undefined, "npm run build", "tsc"],
    [undefined, "./node_modules/.bin/tsc --noEmit", undefined],
    ["packages/browser", "yarn run test:unit", "node --test"],
    ["packages/legacy", "bun run test:unit", "node --test"],
    ["packages/modern", "bun run test:unit", "node --test"],
    ["packages/override", "npm run build", "node build.mjs"],
    ["packages/server", "pnpm run test:unit", "node --test"],
  ]);
});

it("型検査では作業ツリー外のリンクと実行できない候補を飛ばして親の tsc を選ぶ", async (context) => {
  const outside = worktree(context);
  outside.write("tsc", "#!/bin/sh\n", 0o755);
  const { root, write } = worktree(context);
  write("node_modules/.bin/tsc", "#!/bin/sh\n", 0o755);
  write("packages/app/package.json", "{}");
  write("packages/app/tsconfig.json", "{}");
  write("packages/node_modules/.bin/tsc", "not executable\n");
  mkdirSync(join(root, "packages/app/node_modules/.bin"), { recursive: true });
  symlinkSync(
    join(outside.root, "tsc"),
    join(root, "packages/app/node_modules/.bin/tsc"),
  );
  const [task] = await availableWorktreeJobs(root);
  expect(task).toMatchObject({
    group: "TypeScript",
    modulePath: "packages/app",
    command: "../../node_modules/.bin/tsc --project tsconfig.json --noEmit",
  });
  expect(await findWorktreeJob(root, task.key)).toMatchObject({
    cwd: join(root, "packages/app"),
    exe: "../../node_modules/.bin/tsc",
    args: ["--project", "tsconfig.json", "--noEmit"],
  });
  rmSync(join(root, "node_modules/.bin/tsc"));
  expect(await availableWorktreeJobs(root)).toEqual([]);
  expect(await findWorktreeJob(root, task.key)).toBeUndefined();
});
