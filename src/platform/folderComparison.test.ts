import { deferred } from "../../test/deferred.ts";
import {
  mkdtemp,
  mkdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderComparison } from "./folderComparison.ts";

let base: string;
let left: string;
let right: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "grove-compare-"));
  left = join(base, "left");
  right = join(base, "right");
  await mkdir(left);
  await mkdir(right);
  await writeFile(join(left, "file"), "A");
  await writeFile(join(right, "file"), "B");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});
function setup() {
  return folderComparison(async (side) => (side === "left" ? left : right));
}
it("再比較前の行や別画面の行からは本文を読めない", async () => {
  const { api, reset } = setup();
  const first = await api.chooseComparisonFolders("a");
  expect(first?.rows[0]?.status).toBe("different");
  if (!first) throw Error();
  const read = () =>
    api.readFolderDifference("a", first.revision, first.rows[0].id);
  await expect(read()).resolves.toEqual({
    status: "ready",
    left: "A",
    right: "B",
  });
  await expect(
    api.readFolderDifference("b", first.revision, 0),
  ).rejects.toThrow(/比較するフォルダーを選び直して/);
  const next = await api.refreshComparisonFolders("a", "size");
  await expect(read()).rejects.toThrow(/比較するフォルダーを選び直して/);
  expect(next.rows[0]?.status).toBe("same");
  api.closeFolderComparison("b");
  await expect(
    api.readFolderDifference("a", next.revision, next.rows[0].id),
  ).resolves.toMatchObject({ status: "ready" });
  reset();
  await expect(api.refreshComparisonFolders("a", "bytes")).rejects.toThrow(
    /比較するフォルダーを選び直して/,
  );
});
it("選択したフォルダーの同名置換後に本文を返さず再比較も拒む", async () => {
  const { api } = setup();
  const first = await api.chooseComparisonFolders("a");
  if (!first) throw Error();
  await rename(right, right + "-old");
  await mkdir(right);
  await writeFile(join(right, "file"), "replacement");
  await expect(
    api.readFolderDifference("a", first.revision, first.rows[0].id),
  ).rejects.toThrow(/比較するフォルダーを選び直して/);
  await expect(api.refreshComparisonFolders("a", "bytes")).rejects.toThrow(
    /比較するフォルダーを選び直して/,
  );
});
it("リンクや同じフォルダーを左右に指定できない", async () => {
  await symlink(left, left + "-link");
  for (const path of [left, left + "-link"]) {
    const { api } = folderComparison(async (side) =>
      side === "left" ? left : path,
    );
    await expect(api.chooseComparisonFolders("a")).rejects.toThrow(
      /比較するフォルダーを選び直して/,
    );
  }
});
it("閉じた後に選択結果が届いても次の選択や読み取りを開始しない", async () => {
  const choice = deferred<string>();
  const pick = vi.fn(() => choice.promise);
  const { api } = folderComparison(pick);
  const pending = api.chooseComparisonFolders("a");
  api.closeFolderComparison("a");
  choice.resolve(left);
  await expect(pending).resolves.toBeUndefined();
  expect(pick).toHaveBeenCalledTimes(1);
  await expect(api.refreshComparisonFolders("a", "size")).rejects.toThrow(
    /比較するフォルダーを選び直して/,
  );
});
it("右の選択を取り消したら左の指定も破棄する", async () => {
  const { api } = folderComparison(async (side) =>
    side === "left" ? left : undefined,
  );
  await expect(api.chooseComparisonFolders("a")).resolves.toBeUndefined();
  await expect(api.refreshComparisonFolders("a", "bytes")).rejects.toThrow(
    /比較するフォルダーを選び直して/,
  );
});
it("続けて選んだ行を処理し、再読込と競合した古い本文は返さない", async () => {
  const { api } = setup();
  const result = await api.chooseComparisonFolders("a");
  if (!result) throw Error();
  const read = () =>
    api.readFolderDifference("a", result.revision, result.rows[0].id);
  const first = read();
  const second = read();
  const responses = await Promise.allSettled([first, second]);
  expect(responses[1]).toMatchObject({
    status: "fulfilled",
    value: { status: "ready" },
  });
  const old = read();
  const refresh = api.refreshComparisonFolders("a", "size");
  await Promise.all([
    expect(old).rejects.toThrow(/比較するフォルダーを選び直して/),
    expect(refresh).resolves.toMatchObject({ mode: "size" }),
  ]);
});
it("選択したルート自体が .git 配下なら走査しない", async () => {
  const target = join(left, ".git", "objects");
  await mkdir(target, { recursive: true });
  const { api } = folderComparison(async (side) =>
    side === "left" ? target : right,
  );
  await expect(api.chooseComparisonFolders("a")).rejects.toThrow(/選び直して/);
});
it("選び直しを途中で取り消したら元の比較の本文を開ける", async () => {
  let cancel = false;
  const { api } = folderComparison(async (side) =>
    side === "left" ? left : cancel ? undefined : right,
  );
  const first = await api.chooseComparisonFolders("a");
  if (!first) throw Error();
  cancel = true;
  await expect(api.chooseComparisonFolders("b")).resolves.toBeUndefined();
  await expect(
    api.readFolderDifference("a", first.revision, first.rows[0].id),
  ).resolves.toMatchObject({ status: "ready", left: "A", right: "B" });
});

it("正しいUTF-8の置換文字を含む親フォルダーを選択できる", async () => {
  const parent = join(base, "valid-�-folder");
  await mkdir(parent);
  const moved = join(parent, "left");
  await rename(left, moved);
  left = moved;
  expect(
    (await setup().api.chooseComparisonFolders("a"))?.rows[0]?.status,
  ).toBe("different");
});

it.runIf(process.platform === "linux")(
  "同じ表示名になる不正なバイト列のフォルダーがある場合は選択を拒む",
  async () => {
    left = join(base, "�");
    await mkdir(left);
    const ambiguous = Buffer.concat([Buffer.from(base + "/"), Buffer.of(255)]);
    await mkdir(ambiguous);
    const pick = vi.fn(async (side: "left" | "right") => {
      if (side === "left") return left;
      await rm(ambiguous, { recursive: true });
      return right;
    });
    await expect(
      folderComparison(pick).api.chooseComparisonFolders("a"),
    ).rejects.toThrow(/選び直し/);
    expect(pick).toHaveBeenCalledOnce();
  },
);
