import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import * as java from "../src/modules/java/java.ts";
import type { JpaResult } from "../src/modules/java/jpaDeclarations.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "orm.xml";
const source = `<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm">
  <entity class="store.Order" name="SavedOrder"/>
</entity-mappings>
`;

it("JPA の作業ツリー検索はセッションのファイルを調べ、未保存の XML をディスクに書き込まない", async () => {
  const root = await mkdtemp(join(tmpdir(), "grove-jpa-inspections-"));
  const repository = join(root, "repo");
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "sessions.db"), () => {});
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), source);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", [...testGitIdentity, ...args], {
        cwd,
        encoding: "utf8",
      }).trim();
    git(repository, "init", "-q");
    git(repository, "add", ".");
    git(repository, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "注文");
    const draft = source.replace("SavedOrder", "DraftOrder");
    await expect(
      service.api.searchJpaDeclarations(session.id, randomUUID(), {
        path,
        source: draft,
      }),
    ).resolves.toMatchObject({
      kind: "project",
      javaUnavailable: false,
      skipped: 0,
      declarations: [
        { path, line: 2, owner: "store.Order", name: "DraftOrder" },
      ],
    });
    expect(await readFile(join(session.cwd, path), "utf8")).toBe(source);
    expect(await readFile(join(repository, path), "utf8")).toBe(source);
    const metadata = git(session.cwd, "rev-parse", "--absolute-git-dir");
    await rm(join(metadata, "grove-owner"));
    await expect(
      service.api.searchJpaDeclarations(session.id, randomUUID(), {
        path,
        source: draft,
      }),
    ).rejects.toThrow(/所有情報/);
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("JPA 解析の並行上限で止まった要求は、中止した解析が終了した後に再試行できる", async () => {
  const service = new Service(":memory:", () => {});
  const first = deferred<JpaResult>();
  const second = deferred<JpaResult>();
  const analyze = vi
    .spyOn(java, "javaJpaDeclarations")
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const requestId = randomUUID();
  const siblingId = randomUUID();
  const retryId = randomUUID();
  const sourceJava = "@jakarta.persistence.Entity class Order {}";
  const ignored: JpaResult = { kind: "declarations", declarations: [] };
  try {
    const active = service.api.jpaDeclarations(
      requestId,
      sourceJava,
      "Order.java",
    );
    await expect(
      service.api.jpaDeclarations(requestId, source, path),
    ).resolves.toEqual({ kind: "busy" });
    const sibling = service.api.jpaDeclarations(
      siblingId,
      sourceJava,
      "Order.java",
    );
    await expect(
      service.api.jpaDeclarations(retryId, source, path),
    ).resolves.toEqual({ kind: "busy" });

    service.api.cancelJpaInspection(requestId);
    expect(analyze.mock.calls[0][2]?.aborted).toBe(true);
    expect(analyze.mock.calls[1][2]?.aborted).toBe(false);
    await expect(
      service.api.jpaDeclarations(retryId, source, path),
    ).resolves.toEqual({ kind: "busy" });
    first.resolve(ignored);
    await expect(active).resolves.toEqual({ kind: "cancelled" });
    await expect(
      service.api.jpaDeclarations(retryId, source, path),
    ).resolves.toEqual({
      kind: "declarations",
      declarations: [
        {
          line: 2,
          kind: "entity",
          owner: "store.Order",
          member: "",
          name: "SavedOrder",
        },
      ],
    });

    const stopping = service.shutdown();
    await expect(
      service.api.jpaDeclarations(randomUUID(), source, path),
    ).resolves.toEqual({ kind: "cancelled" });
    expect(analyze.mock.calls[1][2]?.aborted).toBe(true);
    second.resolve(ignored);
    await expect(sibling).resolves.toEqual({ kind: "cancelled" });
    await stopping;
  } finally {
    first.resolve(ignored);
    second.resolve(ignored);
    await service.shutdown();
    service.store.db.close();
    analyze.mockRestore();
  }
});
