import { it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as gitCli from "../src/modules/git/cli.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
it(
  "参照元を比較元と比較先で分け、削除済みモジュールと未保存の差異を区別する",
  { timeout: 15000 },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-impact-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    const service = new Service(join(root, "state.db"), () => {});
    onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "古い.ts"), "export const count=1;");
    writeFileSync(join(repo, "first.test.ts"), 'import "./古い.js";');
    writeFileSync(join(repo, "second.test.ts"), 'import "./新しい.js";');
    writeFileSync(join(repo, "binary.ts"), "\0");
    writeFileSync(join(repo, "large.ts"), "x".repeat(300000));
    writeFileSync(join(repo, "config.json"), "{}");
    writeFileSync(
      join(repo, "consumer.ts"),
      'import config from "./config.json";',
    );
    writeFileSync(join(repo, "asset.bin"), "\0");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "base",
    );
    const session = await service.api.create(repo, "test");
    writeFileSync(join(session.cwd, "config.json"), '{"debug":true}');
    const config = await service.api.inspect(session.id);
    const report = await service.api.impact(
      session.id,
      session.base,
      config.rev,
    );
    for (const side of [report.previous, report.current]) {
      expect(side.results).toMatchObject([
        { path: "consumer.ts", via: "config.json", distance: 1 },
      ]);
      expect(side).toMatchObject({
        direct: 1,
        parsed: 4,
        omitted: 2,
        unresolved: 1,
      });
    }
    writeFileSync(join(session.cwd, "config.json"), "{}");
    renameSync(join(session.cwd, "古い.ts"), join(session.cwd, "新しい.ts"));
    const { rev } = await service.api.inspect(session.id);
    writeFileSync(join(session.cwd, "second.test.ts"), "// later");
    const result = await service.api.impact(session.id, session.base, rev);
    expect(result.previous.results.map((entry) => entry.path)).toEqual([
      "first.test.ts",
    ]);
    expect(result.current.results.map((entry) => entry.path)).toEqual([
      "second.test.ts",
    ]);
    expect(result.current.omitted).toBe(2);
    expect(result.previous.unresolved).toBe(1);
    expect(result.current.tests).toBe(1);
  },
);

it("版にある参照行を言語ごとの改行で抜粋し、置換参照が変わったら古い行の読込を拒む", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "grove-impact-source-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  mkdirSync(join(repo, "src"));
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "state.db"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo }).toString().trim();
  git("init", "-q");
  const longComment = "// " + "x".repeat(400);
  const script = `// one\u2028// two\u2029${longComment}\r\n// four\rimport { value } from "./core.js";\n`;
  writeFileSync(join(repo, "bridge.ts"), script);
  writeFileSync(join(repo, "core.ts"), "export const value = 1;\n");
  writeFileSync(
    join(repo, "src", "layer.rs"),
    "// first\u2028still first\r\nuse crate::\nleaf;\n",
  );
  writeFileSync(join(repo, "src", "leaf.rs"), "pub const VALUE: usize = 1;\n");
  writeFileSync(join(repo, "oversize.ts"), " ".repeat(256 * 1024 + 1));
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "Reference lines");
  writeFileSync(join(session.cwd, "core.ts"), "export const value = 2;\n");
  writeFileSync(
    join(session.cwd, "src", "leaf.rs"),
    "pub const VALUE: usize = 2;\n",
  );
  const { rev } = await service.api.inspect(session.id);
  const report = await service.api.impact(session.id, session.base, rev);
  const scriptLink = report.previous.links.find(
    ({ path }) => path === "bridge.ts",
  )!;
  const rustLink = report.current.links.find(
    ({ path }) => path === "src/layer.rs",
  )!;
  expect(scriptLink.line).toBe(5);
  expect(rustLink.line).toBe(2);
  expect(rustLink.referenceLine).toBe(3);
  const another = await service.api.create(repo, "Independent reference lines");
  const first = service.api.impactSource(
    session.id,
    session.base,
    scriptLink.path,
    scriptLink.line,
    scriptLink.sourceVersion,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const unrelated = service.api.impactSource(
    another.id,
    another.base,
    scriptLink.path,
    scriptLink.line,
    scriptLink.sourceVersion,
  );
  const latest = service.api.impactSource(
    session.id,
    rev,
    rustLink.path,
    rustLink.referenceLine,
    rustLink.sourceVersion,
  );
  await Promise.all([
    expect(first).rejects.toMatchObject({ name: "AbortError" }),
    expect(latest).resolves.toContainEqual({
      number: 3,
      text: "leaf;",
    }),
    expect(unrelated).resolves.toEqual(
      expect.arrayContaining([
        { number: 5, text: 'import { value } from "./core.js";' },
      ]),
    ),
  ]);
  const excerpt = await service.api.impactSource(
    session.id,
    session.base,
    scriptLink.path,
    scriptLink.line,
    scriptLink.sourceVersion,
  );
  expect(excerpt).toContainEqual({
    number: 5,
    text: 'import { value } from "./core.js";',
  });
  expect(excerpt).toContainEqual({
    number: 3,
    text: longComment.slice(0, 320) + "…",
  });
  expect(
    await service.api.impactSource(
      session.id,
      rev,
      rustLink.path,
      rustLink.referenceLine,
      rustLink.sourceVersion,
    ),
  ).toContainEqual({
    number: 3,
    text: "leaf;",
  });
  for (const [path, line] of [
    ["missing.ts", 5],
    ["oversize.ts", 5],
    ["bridge.ts", 40],
  ] as const)
    expect(
      await service.api.impactSource(
        session.id,
        session.base,
        path,
        line,
        scriptLink.sourceVersion,
      ),
    ).toBeUndefined();

  const original = git("rev-parse", "HEAD:bridge.ts");
  const replacement = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: repo,
    input: script.replace("{ value }", "{ other }"),
  })
    .toString()
    .trim();
  git("replace", original, replacement);
  expect(git("cat-file", "-p", original)).toContain("{ other }");
  expect(
    await service.api.impactSource(
      session.id,
      session.base,
      scriptLink.path,
      scriptLink.line,
      scriptLink.sourceVersion,
    ),
  ).toBeUndefined();
  const refreshed = await service.api.impact(session.id, session.base, rev);
  const newLink = refreshed.previous.links.find(
    ({ path }) => path === "bridge.ts",
  )!;
  expect(
    await service.api.impactSource(
      session.id,
      session.base,
      newLink.path,
      newLink.line,
      newLink.sourceVersion,
    ),
  ).toContainEqual({
    number: 5,
    text: 'import { other } from "./core.js";',
  });

  const replacementCommit = git(
    ...testGitIdentity,
    "commit-tree",
    rev,
    "-m",
    "Replace before",
  );
  const runGit = gitCli.git;
  const gitWithReplacement = vi
    .spyOn(gitCli, "git")
    .mockImplementation(async (...args) => {
      const output = await runGit(...args);
      if (args[1].includes("diff"))
        git("replace", session.base, replacementCommit);
      return output;
    });
  try {
    await expect(
      service.api.impact(session.id, session.base, rev),
    ).rejects.toThrow("解析中に Git の置換参照が変わりました。");
  } finally {
    gitWithReplacement.mockRestore();
  }
  expect(
    (await service.api.impact(session.id, session.base, rev)).changed,
  ).toBe(0);

  git("replace", "-d", session.base, original);
  const blob = (body: string) =>
    execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: repo,
      input: body,
    })
      .toString()
      .trim();
  git("replace", blob("unrelated\n"), blob("permanent\n"));
  const peerImport = blob(script.replace("./core.js", "./peer.js"));
  let phase = "initial";
  const transient = vi
    .spyOn(gitCli, "git")
    .mockImplementation(async (...args) => {
      const output = await runGit(...args);
      if (args[1].includes("diff") && phase === "initial") {
        git("replace", original, peerImport);
        phase = "replaced";
      } else if (args[1].includes("cat-file") && phase === "replaced") {
        git("replace", "-d", original);
        phase = "restored";
      }
      return output;
    });
  try {
    expect(await service.api.impact(session.id, session.base, rev)).toEqual(
      report,
    );
    expect(phase).toBe("restored");
  } finally {
    transient.mockRestore();
  }
});
