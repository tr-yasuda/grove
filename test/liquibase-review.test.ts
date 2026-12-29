import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { LiquibaseRequest } from "../src/modules/liquibase/contract.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const REQUEST_ID = "bb5b80b9-eedd-46b7-a3af-1a742720f405";
const changelog = "resources/db/master.xml";
const baselineXml = `<?xml version="1.0" encoding="UTF-8"?>
<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog">
    <changeSet id="accounts" author="sam">
        <createTable tableName="account"/>
    </changeSet>
</databaseChangeLog>
`;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function compareInWorktree(
  check: (fixture: {
    cwd: string;
    repo: string;
    compare: (override?: Partial<LiquibaseRequest>) => unknown;
    checkpoint: () => Promise<string>;
    baselineFile: (revision: string) => unknown;
    compareFromOtherSession: (revision: string) => Promise<unknown>;
  }) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-liquibase-test-"));
  const repo = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(":memory:", () => {});
  try {
    await mkdir(join(repo, "resources/db"), { recursive: true });
    await writeFile(join(repo, changelog), baselineXml);
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "Base changelog");
    const base = git(repo, "rev-parse", "HEAD");
    const session = await service.api.create(repo, "changelog を比較");
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "[]",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    await check({
      cwd: session.cwd,
      repo,
      checkpoint: async () => (await service.api.inspect(session.id)).rev,
      baselineFile: (revision) =>
        dispatchDesktopRequest(handlers, "gitRevisionFile", [
          session.id,
          revision,
          revision,
          changelog,
          null,
        ]),
      compareFromOtherSession: async (revision) => {
        const other = await service.api.create(repo, "別セッションでレビュー");
        return dispatchDesktopRequest(handlers, "compareLiquibase", [
          other.id,
          { base: revision, changelog, searchRoot: "resources" },
          REQUEST_ID,
        ]);
      },
      compare: (override = {}) =>
        dispatchDesktopRequest(handlers, "compareLiquibase", [
          session.id,
          { base, changelog, searchRoot: "resources", ...override },
          REQUEST_ID,
        ]),
    });
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}

it("同じ ID の変更を比較元と作業ツリーの宣言位置付きで返す", async () => {
  await compareInWorktree(async ({ compare, cwd, repo }) => {
    await writeFile(
      join(cwd, changelog),
      baselineXml.replace('"account"', '"customer"'),
    );
    expect(await compare()).toMatchObject({
      kind: "compared",
      issues: [],
      changes: [
        {
          id: "accounts",
          author: "sam",
          logicalPath: "db/master.xml",
          status: "changed",
          before: { path: changelog, line: 3 },
          after: { path: changelog, line: 3 },
        },
      ],
    });
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});

it("比較元がローカルにない場合は作業ツリーを基準として結果を返さない", async () => {
  await compareInWorktree(async ({ compare }) => {
    expect(await compare({ base: "0".repeat(40) })).toEqual({
      kind: "invalidBaseline",
    });
  });
});

it("保存したチェックポイントの tree を比較元にし、別セッションの tree を拒否する", async () => {
  await compareInWorktree(
    async ({
      compare,
      cwd,
      checkpoint,
      baselineFile,
      compareFromOtherSession,
    }) => {
      const snapshot = baselineXml
        .replace("    <changeSet", "    <!-- Checkpoint -->\n    <changeSet")
        .replace('"account"', '"snapshot_account"');
      await writeFile(join(cwd, changelog), snapshot);
      const tree = await checkpoint();
      expect(git(cwd, "cat-file", "-t", tree)).toBe("tree");
      await writeFile(join(cwd, changelog), baselineXml);
      expect(await compare({ base: tree })).toMatchObject({
        kind: "compared",
        issues: [],
        changes: [
          {
            id: "accounts",
            status: "changed",
            before: { path: changelog, line: 4 },
            after: { path: changelog, line: 3 },
          },
        ],
      });
      expect(await baselineFile(tree)).toEqual({ before: snapshot, after: "" });
      expect(await compareFromOtherSession(tree)).toEqual({
        kind: "invalidBaseline",
      });
      expect(
        await compare({ base: git(cwd, "rev-parse", "HEAD^{tree}") }),
      ).toEqual({ kind: "invalidBaseline" });
    },
  );
});
