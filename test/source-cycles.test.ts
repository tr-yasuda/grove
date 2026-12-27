import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function compare(
  baseFiles: Record<string, string>,
  edit: (cwd: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "grove-source-cycles-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "state.db"), () => {});
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    for (const [path, source] of Object.entries(baseFiles))
      writeFileSync(join(repo, path), source);
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "base");
    const session = await service.api.create(repo, "cycle review");
    edit(session.cwd);
    const { rev } = await service.api.inspect(session.id);
    const result = await service.api.impact(session.id, session.base, rev);
    return result.cycles;
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}

it("実 Git の比較先で新設した循環を、各宣言の行とともに返す", async () => {
  const cycles = await compare(
    {
      "api.ts": "export const api = 1;\n",
      "types.ts": '\nexport { api } from "./api.js";\n',
    },
    (cwd) =>
      writeFileSync(
        join(cwd, "api.ts"),
        'export const api = 1;\n\nimport "./types.js";\n',
      ),
  );

  expect(cycles.introduced).toEqual({
    total: 1,
    paths: [
      {
        steps: [
          { from: "api.ts", to: "types.ts", line: 3 },
          { from: "types.ts", to: "api.ts", line: 2 },
        ],
        omittedSteps: 0,
      },
    ],
  });
});

it("同じ循環グループ内の追加と別の循環の解消を、宣言行の移動から区別する", async () => {
  const cycles = await compare(
    {
      "a.ts": 'import "./b";\n',
      "b.ts": 'import "./c";\n',
      "c.ts": 'import "./a";\n',
      "legacy.ts": '\nexport * from "./metrics";\n',
      "metrics.ts": 'import "./legacy";\n',
    },
    (cwd) => {
      writeFileSync(join(cwd, "b.ts"), 'import "./c";\nimport "./a";\n');
      writeFileSync(join(cwd, "c.ts"), '\n\nimport "./a";\n');
      writeFileSync(join(cwd, "legacy.ts"), "export const legacy = true;\n");
    },
  );

  expect(cycles.introduced).toEqual({
    total: 1,
    paths: [
      {
        steps: [
          { from: "b.ts", to: "a.ts", line: 2 },
          { from: "a.ts", to: "b.ts", line: 1 },
        ],
        omittedSteps: 0,
      },
    ],
  });
  expect(cycles.resolved).toEqual({
    total: 1,
    paths: [
      {
        steps: [
          { from: "legacy.ts", to: "metrics.ts", line: 2 },
          { from: "metrics.ts", to: "legacy.ts", line: 1 },
        ],
        omittedSteps: 0,
      },
    ],
  });
});

it("Git が対応付けた改名とそれに伴う import パスの更新だけで件数を変えない", async () => {
  const cycles = await compare(
    {
      "old.ts": 'import "./stable";\n',
      "stable.ts": 'import "./old";\n',
    },
    (cwd) => {
      renameSync(join(cwd, "old.ts"), join(cwd, "new.ts"));
      writeFileSync(join(cwd, "stable.ts"), 'import "./new";\n');
    },
  );

  expect(cycles.introduced).toEqual({ total: 0, paths: [] });
  expect(cycles.resolved).toEqual({ total: 0, paths: [] });
});

it("片側の本文省略・構文エラー・参照先の曖昧さから循環の新設を推測しない", async () => {
  const cycles = await compare(
    {
      "ambiguous.ts": 'import "./linked";\n',
      "linked.ts": 'import "./ambiguous";\n',
      "linked.tsx": "export const linked = true;\n",
      "large.ts":
        "/*" + " ".repeat(256 * 1024) + '*/\nimport "./large-partner";\n',
      "large-partner.ts": 'import "./large";\n',
      "broken.ts": "export {\n",
      "broken-partner.ts": 'import "./broken";\n',
      "api.ts": "export const api = 1;\n",
      "types.ts": 'export { api } from "./api";\n',
    },
    (cwd) => {
      rmSync(join(cwd, "linked.tsx"));
      writeFileSync(join(cwd, "large.ts"), 'import "./large-partner";\n');
      writeFileSync(join(cwd, "broken.ts"), 'import "./broken-partner";\n');
      writeFileSync(
        join(cwd, "api.ts"),
        'import "./types";\nexport const api = 1;\n',
      );
    },
  );

  expect(cycles.previous).toEqual({
    skipped: 1,
    parseErrors: 1,
    unresolved: 1,
  });
  expect(cycles.current).toEqual({ skipped: 0, parseErrors: 0, unresolved: 0 });
  expect(cycles.introduced.total).toBe(1);
  expect(cycles.introduced.paths[0].steps).toEqual([
    { from: "api.ts", to: "types.ts", line: 1 },
    { from: "types.ts", to: "api.ts", line: 1 },
  ]);
  expect(cycles.resolved.total).toBe(0);
});
