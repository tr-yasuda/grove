import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { installGitHubCli, repository } from "./fixtures/githubCli.ts";

it("PR の関連付けは再起動後も対象セッションだけに残る", () => {
  const dir = mkdtempSync(join(tmpdir(), "grove-link-"));
  const path = join(dir, "sessions.db");
  let service = new Service(path, () => {});
  try {
    for (const id of ["a", "b"])
      service.store.add({
        id,
        repo: "test",
        cwd: id,
        name: id,
        base: "a".repeat(40),
        state: "ready",
        archived: 0,
      });
    const link = { repo: "org/test", number: 4, ci: "SUCCESS", unresolved: 2 };
    const handlers = {
      ...service.api,
      choose: async () => undefined,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {
        throw Error("予期しない画面の再読み込み");
      },
      pluginCatalog: async () => {
        throw Error("予期しないカタログ取得");
      },
      setDialogLanguage: () => {},
      terminal: async () => {},
      terminalDrained: () => {},
      input: () => {},
    };
    dispatchDesktopRequest(handlers, "githubLink", ["a", link]);
    service.store.db.close();
    service = new Service(path, () => {});
    expect(service.api.list().map((s) => s.github)).toEqual([undefined, link]);
    service.store.db
      .prepare("INSERT INTO github_links VALUES (?, ?)")
      .run("b", "{");
    expect(service.api.list().map((s) => s.github)).toEqual([undefined, link]);
    service.api.githubLink("a", null);
    expect(service.api.list().some((s) => s.github)).toBe(false);
  } finally {
    service.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("紐付けた PR を開き直すと CI と古い版を含む未解決件数が更新される", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grove-link-refresh-"));
  const service = new Service(":memory:", () => {});
  try {
    const bin = installGitHubCli(dir, {
      base: "a".repeat(40),
      head: "b".repeat(40),
      diff: "diff --git a/settings.ts b/settings.ts\n",
    });
    vi.stubEnv("PATH", bin);
    const id = "a";
    service.store.add({
      id,
      repo: "test",
      cwd: id,
      name: id,
      base: "a".repeat(40),
      state: "ready",
      archived: 0,
    });
    const link = { repo: repository, number: 12, ci: "—", unresolved: null };
    service.api.githubLink(id, link);
    await service.api.githubPull(repository, 12, id);
    expect(service.api.list()[0].github).toEqual({
      ...link,
      ci: "failure",
      unresolved: 2,
    });
    const otherLink = { ...link, number: 13 };
    service.api.githubLink(id, otherLink);
    expect(await service.api.githubPull(repository, 12, id)).toMatchObject({
      number: 12,
      summary: { ci: "failure", unresolved: 2 },
    });
    expect(service.api.list()[0].github).toEqual(otherLink);
    service.api.githubLink(id, { ...link, ci: "failure", unresolved: null });
    await service.api.githubPull(repository, 12, id);
    expect(service.api.list()[0].github).toEqual({
      ...link,
      ci: "failure",
      unresolved: 2,
    });
    const updating = service.api.githubPull(repository, 12, id);
    service.api.githubLink(id, null);
    await updating;
    expect(service.api.list()[0].github).toBeUndefined();
    service.api.githubLink(id, link);
    const closing = service.api.githubPull(repository, 12, id);
    await service.shutdown();
    service.store.db.close();
    await expect(closing).resolves.toMatchObject({ number: 12 });
  } finally {
    vi.unstubAllEnvs();
    if (service.store.db.isOpen) service.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("セッションから外れたリポジトリへの書き込みを GitHub CLI の起動前に止める", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grove-repo-check-"));
  const service = new Service(":memory:", () => {});
  try {
    const bin = installGitHubCli(dir, {
      base: "a".repeat(40),
      head: "b".repeat(40),
      diff: "",
    });
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    vi.stubEnv("ADE_WORKTREES", join(dir, "trees"));
    const repo = join(dir, "work");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--allow-empty",
        "-qm",
        "initial",
      ],
      { cwd: repo },
    );
    const session = await service.create(repo, "PR");
    await expect(
      service.api.githubExecute(session.id, repository, {
        kind: "merge",
        baseRef: "main",
        headRef: "update-settings",
        method: "merge",
        number: 12,
        baseSha: "a".repeat(40),
        headSha: "b".repeat(40),
      }),
    ).rejects.toThrow(errorWithMessage("remote"));
    expect(
      (await service.api.githubLocal(session.id)).uncertain,
    ).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    service.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("GitHub 操作の開始直後から同じセッションのアーカイブと依頼を拒否する", async () => {
  const service = new Service(":memory:", () => {});
  try {
    for (const id of ["a", "b"])
      service.store.add({
        id,
        repo: "test",
        cwd: id,
        name: id,
        base: "a".repeat(40),
        state: "ready",
        archived: 0,
      });
    const pending = service.api
      .githubExecute("a", repository, {
        kind: "rerun",
        headSha: "a".repeat(40),
        runId: 1,
        attempt: 1,
      })
      .catch(() => {});
    try {
      const receipt = service.store.db
        .prepare("SELECT receipt FROM github_sends WHERE sid=?")
        .get("a")?.receipt;
      expect(receipt).toContain("run 1 · attempt 1");
      expect(receipt).toContain("a".repeat(40));
      service.api.archive("b", true);
      expect(() => service.api.archive("a", true)).toThrow(
        errorWithMessage("GitHub"),
      );
      expect(() => service.api.run("a", "")).toThrow(
        errorWithMessage("GitHub"),
      );
    } finally {
      await pending;
    }
    service.api.archive("a", true);
    expect(service.store.get("a").archived).toBe(1);
  } finally {
    service.store.db.close();
  }
});

it("作業先がなくても過去の送信結果を確認でき、新しい送信前の拒否は記録を残さない", async () => {
  const service = new Service(":memory:", () => {});
  try {
    const id = "missing";
    const head = "a".repeat(40);
    service.store.add({
      id,
      repo: "missing",
      cwd: "missing/worktree",
      name: id,
      base: head,
      state: "ready",
      archived: 0,
    });
    service.store.db
      .prepare("INSERT INTO github_sends(sid,receipt) VALUES (?,?)")
      .run(id, "review #12");
    const status = await service.api.githubLocal(id);
    expect(status.uncertain).toBe("review #12");
    service.api.githubAcknowledge(id, "review #12");
    await expect(service.api.githubLocal(id)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      service.api.githubExecute(id, repository, {
        kind: "push",
        branch: "main",
        head,
      }),
    ).rejects.toThrow(errorWithMessage("作業先"));
    expect(
      service.store.db.prepare("SELECT * FROM github_sends").all(),
    ).toEqual([]);
  } finally {
    service.store.db.close();
  }
});

it("Issue からの登録が中断しても再起動後に作成時の題名と下書きが復旧する", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grove-repo-check-"));
  const path = join(dir, "test.db");
  let service = new Service(path, () => {});
  try {
    const bin = installGitHubCli(dir, {
      base: "a".repeat(40),
      head: "b".repeat(40),
      diff: "",
    });
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    vi.stubEnv("ADE_WORKTREES", join(dir, "trees"));
    const repo = join(dir, "work");
    execFileSync("git", ["init", "-q", repo]);
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--allow-empty",
        "-qm",
        "initial",
      ],
      { cwd: repo },
    );
    const session = await service.create(repo, "PR");

    execFileSync(
      "git",
      ["remote", "add", "origin", `https://github.com/${repository}.git`],
      { cwd: repo },
    );
    service.store.db.exec(
      "CREATE TEMP TRIGGER fail BEFORE DELETE ON pending_sessions BEGIN SELECT RAISE(ABORT,'storage fault'); END",
    );
    await expect(
      service.api.githubCreate(session.id, repository, "issue", 11),
    ).rejects.toThrow(errorWithMessage("storage fault"));
    const [pending] = service.api.pendingSessions();
    service.store.db.close();
    service = new Service(path, () => {});
    const created = await service.api.recoverSession(pending.id);
    expect(created.name).toContain("作成時の題名");
    service.store.db.close();
    service = new Service(path, () => {});
    expect(service.api.detail(created.id).initialDraft?.body).toBe(
      `GitHub Issue #11 作成時の題名\nhttps://github.com/${repository}/issues/11\n\n作成時の本文`,
    );
    service.api.initialDraftStored(created.id);
    expect(service.api.detail(created.id).initialDraft?.body).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    service.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
