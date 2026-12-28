import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as java from "../src/modules/java/java.ts";
import { searchJpaProject } from "../src/modules/java/jpaProject.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

it.skipIf(!jdkCompilerAvailable())(
  "作業ツリーの宣言を未保存本文と合わせ、同じ完全修飾名の Java ソースをパスで区別する",
  async ({ onTestFinished }) => {
    const repository = await mkdtemp(join(tmpdir(), "grove-jpa-project-"));
    onTestFinished(() => rm(repository, { recursive: true, force: true }));
    const source = "package store;\nclass Order {}\n";
    const primary = "active/src/main/java/store/Order.java";
    const backup = "backup/src/main/java/store/Order.java";
    const nonmatching = "other/src/main/java/store/Order.java";
    const xml = "active/src/main/resources/META-INF/extension.xml";
    const savedXml =
      '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"><entity class="store.Order"/></entity-mappings>';
    const draft = savedXml.replace(
      'class="store.Order"',
      'class="store.Order" name="DraftName" metadata-complete="true"',
    );
    for (const [path, content] of [
      [primary, source],
      [backup, source],
      [nonmatching, source.replace("store", "elsewhere")],
      [xml, savedXml],
    ]) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), content);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    await expect(
      searchJpaProject(repository, {
        path: xml,
        source: draft,
        directory: "nonexistent",
      }),
    ).resolves.toEqual({ kind: "projectMissingDirectory" });
    const unavailable = vi
      .spyOn(java, "javaJpaProjectDeclarations")
      .mockRejectedValueOnce(Error("JDK unavailable"));
    try {
      await expect(
        searchJpaProject(repository, { path: xml, source: draft }),
      ).resolves.toMatchObject({
        kind: "project",
        javaUnavailable: true,
        declarations: [
          { kind: "entity", owner: "store.Order", candidates: [] },
        ],
      });
    } finally {
      unavailable.mockRestore();
    }
    const result = await searchJpaProject(repository, {
      path: xml,
      source: draft,
    });
    expect(result).toMatchObject({
      kind: "project",
      declarations: [
        {
          path: xml,
          line: 1,
          owner: "store.Order",
          kind: "entity",
          name: "DraftName",
          metadataComplete: true,
          candidates: [
            { path: primary, line: 2, version: fileTextVersion(source) },
            { path: backup, line: 2, version: fileTextVersion(source) },
          ],
        },
      ],
    });
    if (result.kind !== "project")
      throw Error("作業ツリーの結果がありません。");
    expect(result.declarations[0].candidates).toHaveLength(2);
    const location = {
      session: "test",
      ...result.declarations[0].candidates[0],
    };
    await expect(readWorktreeLocation(repository, location)).resolves.toEqual({
      content: source,
    });
    const allowWrite = deferred<void>();
    const queuedSave = withWorktreeLock(repository, async () => {
      await allowWrite.promise;
      await writeFile(join(repository, primary), `// edit\n${source}`);
    });
    const queuedSearch = searchJpaProject(repository, {
      path: xml,
      source: draft,
    });
    allowWrite.resolve();
    await queuedSave;
    await expect(queuedSearch).resolves.toMatchObject({
      declarations: [
        {
          candidates: [
            { path: primary, line: 3 },
            { path: backup, line: 2 },
          ],
        },
      ],
    });
    await expect(
      readWorktreeLocation(repository, location),
    ).resolves.toBeUndefined();
  },
);
