import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";

const repository = "grove-test/project";
const pullNumber = 12;
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const pullPath = `repos/${repository}/pulls/${pullNumber}`;
const review = {
  kind: "review",
  number: pullNumber,
  baseSha,
  headSha,
  event: "COMMENT",
  body: "修正の確認結果",
};

test.each([
  ...[401, 403, 422, 500].map((status) => ({
    name: "HTTP " + status + " の拒否と結果不明を区別する",
    status,
    currentHead: headSha,
    outcome: { error: expect.any(String) },
    transcript: `GET user\nGET ${pullPath}\nGET user\nPOST ${pullPath}/reviews\n`,
    switched: false,
    viewer: 1,
  })),
  {
    status: 200,
    name: "確認後にアカウントが切り替わったら投稿しない",
    viewer: 2,
    currentHead: headSha,
    outcome: { error: expect.stringContaining("アカウント") },
    transcript: "GET user\n",
  },
  {
    status: 200,
    name: "対象の照合中にアカウントが変わったら投稿しない",
    switched: true,
    currentHead: headSha,
    outcome: { error: expect.stringContaining("アカウント") },
    transcript: `GET user\nGET ${pullPath}\nGET user\n`,
  },
  {
    status: 200,
    name: "確認した版へ投稿する",
    currentHead: headSha,
    outcome: { result: expect.stringContaining("42") },
    transcript: `GET user\nGET ${pullPath}\nGET user\nPOST ${pullPath}/reviews\n`,
  },
  {
    status: 200,
    name: "確認後に版が変わったら投稿しない",
    currentHead: "c".repeat(40),
    outcome: {
      error: expect.stringContaining("PR の版または状態が変わりました"),
    },
    transcript: `GET user\nGET ${pullPath}\n`,
  },
])(
  "デスクトップからのレビューで $name",
  async ({
    currentHead,
    outcome,
    transcript,
    viewer = 1,
    switched = false,
    status = 200,
  }) => {
    const work = await mkdtemp(join(tmpdir(), "grove-github-write-"));
    const service = new Service(join(work, "sessions.db"), () => {});
    try {
      const bin = join(work, "bin");
      const checkout = join(work, "repo");
      const requests = join(work, "requests");
      await mkdir(bin);
      await writeFile(
        join(bin, "gh"),
        `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const method = option("--method");
const url = new URL(args.at(-1));
const endpoint = url.pathname.slice(1);
assert.equal(args[0], "api");
assert.equal(option("--hostname"), "github.com");
assert.equal(url.origin, "https://api.github.com");
assert.ok(args.includes("--include"));
fs.appendFileSync(${JSON.stringify(requests)}, method + " " + endpoint + "\\n");
let body;
if(endpoint==="user")body={id:${switched} && fs.readFileSync(${JSON.stringify(requests)},"utf8").includes("GET repos/") ? 2 : ${viewer},login:"test"};
else if (method === "GET") {
  assert.equal(endpoint, ${JSON.stringify(pullPath)});
  body = ${JSON.stringify({
    number: pullNumber,
    state: "open",
    draft: false,
    base: { sha: baseSha, repo: { full_name: repository } },
    head: { sha: currentHead },
  })};
} else {
  assert.equal(method, "POST");
  assert.equal(endpoint, ${JSON.stringify(`${pullPath}/reviews`)});
  assert.equal(option("--input"), "-");
  assert.deepEqual(JSON.parse(fs.readFileSync(0, "utf8")), ${JSON.stringify({
    commit_id: headSha,
    body: review.body,
    event: review.event,
  })});
  if(${status}!==200){process.stdout.write("HTTP/2.0 ${status} Error\\r\\n\\r\\n{}");process.exitCode=1;return;}
  body = ${JSON.stringify({ id: 42, state: "COMMENTED", commit_id: headSha })};
}
process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify(body));
`,
        { mode: 0o700 },
      );
      execFileSync("git", ["init", "-q", "-b", "main", checkout]);
      execFileSync("git", [
        "-C",
        checkout,
        "remote",
        "add",
        "origin",
        `https://github.com/${repository}.git`,
      ]);
      execFileSync("git", [
        "-C",
        checkout,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--allow-empty",
        "-qm",
        "初期コミット",
      ]);
      vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
      vi.stubEnv("ADE_WORKTREES", join(work, "worktrees"));
      const session = await service.create(checkout, "対象 PR");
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

      const result = dispatchDesktopRequest(handlers, "githubExecute", [
        session.id,
        repository,
        review,
        1,
      ]);
      await expect(
        Promise.resolve(result).then(
          (sent) => {
            if (
              !sent ||
              typeof sent !== "object" ||
              !("result" in sent) ||
              !("receipt" in sent)
            )
              throw Error("送信結果がありません");
            expect(
              service.store.db
                .prepare("SELECT receipt FROM github_sends WHERE sid=?")
                .get(session.id)?.receipt,
            ).toBe(sent.receipt);
            dispatchDesktopRequest(handlers, "githubAcknowledge", [
              session.id,
              sent.receipt,
            ]);
            return { result: sent.result };
          },
          (error: Error) => ({ error: error.message }),
        ),
      ).resolves.toEqual(outcome);
      expect(await readFile(requests, "utf8")).toBe(transcript);
      expect(
        service.store.db.prepare("SELECT * FROM github_sends").all(),
      ).toHaveLength(status === 500 ? 1 : 0);
    } finally {
      vi.unstubAllEnvs();
      service.store.db.close();
      await rm(work, { recursive: true, force: true });
    }
  },
);
