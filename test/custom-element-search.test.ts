import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findCustomElementRegistrations } from "../src/modules/editor/htmlRegistrationSearch.ts";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";

const htmlPath = "index.html";
const source = "<x-card></x-card>";
const register = 'customElements.define("x-card", Card);';
const query = {
  path: htmlPath,
  source,
  version: fileTextVersion(source),
  cursor: 3,
};

function trackFixtures(cwd: string, ...paths: string[]) {
  execFileSync("git", ["add", "--force", "--", ...paths], { cwd });
}

async function worktree(testWorktree: (cwd: string) => Promise<void>) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-element-search-"));
  try {
    const cwd = join(scratch, "worktree");
    await mkdir(cwd);
    execFileSync("git", ["init", "-q"], { cwd });
    await writeFile(join(cwd, htmlPath), source);
    await testWorktree(cwd);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

test("作業ツリーの候補を全部返し、UTF-16 で位置と本文の版を照合する", async () => {
  await worktree(async (cwd) => {
    const bomSource = `\uFEFF/*😀*/ ${register}\r\n/* two */\u2028${register}\r\n`;
    const archived = "別のパッケージ.mts";
    await writeFile(join(cwd, archived), bomSource);
    await writeFile(join(cwd, "card.js"), `// leading\n${register}`);
    await writeFile(join(cwd, ".gitignore"), "ignored/\n!/card.js\n");
    for (const ignored of ["ignored", "node_modules"]) {
      await mkdir(join(cwd, ignored));
      await writeFile(join(cwd, ignored, "fake.js"), register);
    }
    await writeFile(join(cwd, "types.d.ts"), register);
    trackFixtures(cwd, archived, "node_modules/fake.js", "types.d.ts");
    const signal = new AbortController().signal;
    const result = await findCustomElementRegistrations(
      cwd,
      "session",
      query,
      signal,
    );
    expect(result).toMatchObject({
      kind: "matches",
      tag: "x-card",
      incomplete: false,
    });
    if (result.kind !== "matches") throw Error("候補の一覧が必要です。");
    expect(
      result.locations.map(({ path, line, column }) => [path, line, column]),
    ).toEqual([
      ["card.js", 2, 1],
      [archived, 1, 8],
      [archived, 2, 11],
    ]);
    expect(await readWorktreeLocation(cwd, result.locations[1], true)).toEqual({
      content: bomSource,
    });
    await writeFile(join(cwd, archived), `// moved\n${bomSource}`);
    expect(
      await readWorktreeLocation(cwd, result.locations[1]),
    ).toBeUndefined();
    await writeFile(join(cwd, htmlPath), "<x-other></x-other>");
    expect(
      await readWorktreeLocation(cwd, result.locations[0]),
    ).toBeUndefined();
  });
});

test("読めないファイルと上限超過があっても確認できる登録を返す", async () => {
  await worktree(async (cwd) => {
    await writeFile(
      join(cwd, "1-broken.js"),
      'customElements.define("x-card",',
    );
    await writeFile(join(cwd, "2-large.ts"), "大".repeat(180_000));
    const outside = join(cwd, "..", "secret.js");
    await writeFile(outside, register);
    await symlink(outside, join(cwd, "3-link.js"));
    await writeFile(join(cwd, "4-repeated.js"), `${register}\n`.repeat(101));
    await writeFile(
      join(cwd, "0-unrelated.js"),
      `customElements.define("y-card", Card);`,
    );
    trackFixtures(cwd, ".");
    const result = await findCustomElementRegistrations(
      cwd,
      "session",
      query,
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "matches",
      tag: "x-card",
      incomplete: true,
    });
    if (result.kind !== "matches") throw Error("候補の一覧が必要です。");
    expect(
      result.locations.map(({ path, line, column }) => [path, line, column]),
    ).toEqual(
      Array.from({ length: 100 }, (_, index) => [
        "4-repeated.js",
        index + 1,
        1,
      ]),
    );
  });
});

test("合計の読み込み上限に達したときは取得済みの候補を残す", async () => {
  await worktree(async (cwd) => {
    const unrelated = `/*${" ".repeat(512 * 1024 - 4)}*/`;
    await writeFile(join(cwd, "00-card.js"), register);
    await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        writeFile(join(cwd, `10-archive-${index}.js`), unrelated),
      ),
    );
    trackFixtures(cwd, ".");
    const result = await findCustomElementRegistrations(
      cwd,
      "session",
      query,
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "matches",
      incomplete: true,
      locations: [{ path: "00-card.js", line: 1, column: 1 }],
    });
  });
});

test("独自タグの外と制限を超えた HTML では登録の読み込みを始めない", async () => {
  await worktree(async (cwd) => {
    const signal = new AbortController().signal;
    const onBody = { ...query, cursor: 0 };
    await expect(
      findCustomElementRegistrations(cwd, "session", onBody, signal),
    ).resolves.toEqual({ kind: "noTag" });
    await expect(
      findCustomElementRegistrations(
        cwd,
        "session",
        { ...query, cursor: 100 },
        signal,
      ),
    ).resolves.toEqual({ kind: "noTag" });
    const large = {
      ...query,
      source: `<!--${"大".repeat(180_000)}-->${query.source}`,
    };
    await expect(
      findCustomElementRegistrations(cwd, "session", large, signal),
    ).resolves.toEqual({ kind: "sourceTooLarge" });
    await expect(
      findCustomElementRegistrations(
        cwd,
        "session",
        query,
        AbortSignal.abort(),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
