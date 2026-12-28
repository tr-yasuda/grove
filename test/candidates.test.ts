import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";

async function setup(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-candidates-"));
  const repo = join(root, "project");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GROVE_FAKE", "1");
  vi.stubEnv(
    "PATH",
    join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
  );
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "config", "commit.gpgSign", "false");
  git(repo, "commit", "--allow-empty", "-qm", "initial");
  const db = join(root, "profile.sqlite");
  let service = new Service(db, () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const parent = await service.api.create(repo, "親");
  writeFileSync(join(parent.cwd, "code.ts"), "initial");
  const { rev } = await service.api.inspect(parent.id);
  return {
    parent,
    rev,
    service,
    git,
    idle: () =>
      vi.waitFor(() => expect(service.tasks.size).toBe(0), { timeout: 15000 }),
    restart: () => {
      service.store.db.close();
      service = new Service(db, () => {});
      return service;
    },
  };
}

test(
  "同じ開始版と依頼を各候補に渡し、別セッションのレビュー結果と実行記録を再起動後も区別する",
  { timeout: 30000 },
  async (context) => {
    const { parent, rev, service, git, idle, restart } = await setup(context);
    const { api } = service;
    const pending = api.createCandidates(parent.id, rev, "verify checkout", 2);
    await expect(
      api.createCandidates(parent.id, rev, "duplicate", 2),
    ).rejects.toThrow(errorWithMessage(/準備中/));
    const id = await pending;
    await idle();
    const board = await api.candidateBoard(id);
    expect(board.candidates).toHaveLength(2);
    const [first, second] = board.candidates;
    expect(first.session.cwd).not.toBe(second.session.cwd);
    for (const { session, current } of board.candidates) {
      expect(git(session.cwd, "rev-parse", "HEAD^{tree}")).toBe(rev);
      expect(current).toBe(rev);
      expect(session.state).toBe("completed");
      expect(
        service.store
          .events(session.id)
          .filter((event) => event.kind === "user")
          .map((event) => event.text),
      ).toEqual(["verify checkout"]);
    }
    const candidate = first.session;
    writeFileSync(join(candidate.cwd, "code.ts"), "solution");
    const { rev: target } = await api.inspect(candidate.id);
    expect((await api.candidateBoard(id)).candidates[0].changedFiles).toBe(1);
    await expect(api.reviewCandidate(id, parent.id, rev)).rejects.toMatchObject(
      { message: expect.stringMatching(/候補/) },
    );
    await expect(api.reviewCandidate(id, candidate.id, rev)).rejects.toThrow(
      errorWithMessage(/候補/),
    );
    const review = api.reviewCandidate(id, candidate.id, target);
    await expect(api.reviewCandidate(id, candidate.id, target)).rejects.toThrow(
      errorWithMessage(/準備中/),
    );
    const reviewer = await review;
    await idle();
    await expect(api.reviewCandidate(id, candidate.id, target)).rejects.toThrow(
      errorWithMessage(/候補/),
    );
    expect(api.detail(reviewer).origin?.source).toBe(candidate.id);
    expect(
      git(service.store.get(reviewer).cwd, "rev-parse", "HEAD^{tree}"),
    ).toBe(target);
    expect(existsSync(join(service.store.get(reviewer).cwd, "hello.ts"))).toBe(
      true,
    );
    expect(existsSync(join(candidate.cwd, "hello.ts"))).toBe(false);
    expect(readFileSync(join(second.session.cwd, "code.ts"), "utf8")).toBe(
      "initial",
    );
    const job = {
      command: "pnpm test",
      state: "failed",
      revision: rev,
      locations: [],
    };
    service.store.log(candidate.id, "jobResult", JSON.stringify(job));
    const reopened = restart();
    expect(reopened.api.candidateIndex(parent.id).groups[0].id).toBe(id);
    const restored = await reopened.api.candidateBoard(id);
    expect(restored.candidates[0]).toMatchObject({
      reviewer: { id: reviewer },
      reviewed: target,
      canReview: false,
      job,
    });
    expect(restored.candidates[1].reviewer).toBeUndefined();
    expect(reopened.tasks.size).toBe(0);
  },
);

test(
  "候補生成と独立レビューで初期化中に作業先が変わった場合、turn/start を送らない",
  { timeout: 30000 },
  async (context) => {
    const { parent, rev, service, idle } = await setup(context);
    const { api, store } = service;
    const log = join(parent.cwd, "turns.log");
    vi.stubEnv("GROVE_FIXTURE_REVIEW_LOG", log);
    vi.stubEnv("GROVE_FIXTURE_HANDSHAKE", "change tree");
    const id = await api.createCandidates(parent.id, rev, "verify checkout", 2);
    await idle();
    const { candidates } = await api.candidateBoard(id);
    const first = candidates[0].session;
    const { rev: target } = await api.inspect(first.id);
    const reviewer = await api.reviewCandidate(id, first.id, target);
    await idle();
    expect(existsSync(log)).toBe(false);
    for (const sid of [
      ...candidates.map(({ session }) => session.id),
      reviewer,
    ]) {
      expect(store.get(sid)).toMatchObject({ state: "failed", thread: null });
      expect(
        store
          .events(sid)
          .some(
            (event) => event.kind === "error" && event.text.includes("開始版"),
          ),
      ).toBe(true);
    }
  },
);

test(
  "依存関係から開始した依頼も初期化待ちで開始版が変わると送信しない",
  { timeout: 20000 },
  async (context) => {
    const { parent, service, idle } = await setup(context);
    const task = parent.id;
    const log = join(parent.repo, "turns.log");
    vi.stubEnv("GROVE_FIXTURE_REVIEW_LOG", log);
    vi.stubEnv("GROVE_FIXTURE_HANDSHAKE", "change tree");
    const { revision } = service.api.plan({ kind: "read", task }).rows[0];
    service.api.plan({
      kind: "start",
      task,
      revision,
      prompt: "verify checkout",
      limit: 1,
    });
    await idle();
    expect(existsSync(log)).toBe(false);
    expect(service.store.get(task).state).toBe("failed");
    vi.stubEnv("GROVE_FIXTURE_HANDSHAKE", "");
    const updated = service.api.plan({ kind: "read", task }).rows[0];
    service.api.plan({
      kind: "start",
      task,
      revision: updated.revision,
      prompt: "verify checkout",
      limit: 1,
    });
    await idle();
    expect(service.store.get(task).state).toBe("completed");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  },
);

test(
  "開始版と異なる作業先には依頼を送らない",
  { timeout: 20000 },
  async (context) => {
    const { parent, rev, service, idle } = await setup(context);
    writeFileSync(join(parent.cwd, "code.ts"), "changed");
    service.api.run(parent.id, "verify checkout", [], undefined, [], rev);
    await idle();
    expect(service.store.get(parent.id).state).toBe("failed");
    expect(service.store.get(parent.id).thread).toBeNull();
    expect(
      service.store
        .events(parent.id)
        .some(
          (event) => event.kind === "error" && event.text.includes("開始版"),
        ),
    ).toBe(true);
  },
);

test(
  "独立レビューの送信受付前に保存が失敗すれば、元の紐付けを戻して同じ版へ明示的に再依頼できる",
  { timeout: 30000 },
  async (context) => {
    const { parent, rev, service, idle } = await setup(context);
    const { api, store } = service;
    const id = await api.createCandidates(parent.id, rev, "verify checkout", 2);
    await idle();
    const [first] = (await api.candidateBoard(id)).candidates;
    const candidate = first.session.id;
    const original = await api.reviewCandidate(id, candidate, rev);
    await idle();
    writeFileSync(join(first.session.cwd, "code.ts"), "next");
    const { rev: target } = await api.inspect(candidate);
    store.db.exec(`CREATE TRIGGER fail_review BEFORE INSERT ON events
 WHEN NEW.kind='user' BEGIN SELECT RAISE(ABORT,'injected'); END;`);
    await expect(api.reviewCandidate(id, candidate, target)).rejects.toThrow(
      errorWithMessage(/injected/),
    );
    store.db.exec("DROP TRIGGER fail_review");
    expect((await api.candidateBoard(id)).candidates[0]).toMatchObject({
      reviewer: { id: original },
      reviewed: rev,
      canReview: true,
    });
    expect(service.tasks.size).toBe(0);
    const retried = await api.reviewCandidate(id, candidate, target);
    await idle();
    expect((await api.candidateBoard(id)).candidates[0]).toMatchObject({
      reviewer: { id: retried },
      reviewed: target,
      canReview: false,
    });
  },
);
