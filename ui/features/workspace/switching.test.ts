import { expect, it } from "vitest";
import { Views } from "./switching.ts";

function review(files: string[]) {
  return {
    meta: {
      rev: "target",
      head: "head",
      branch: "main",
      branches: [],
      trees: [],
      files,
      stagedChangesDiffer: false,
    },
    editing: false,
    file: "active.ts",
    dir: "",
    preview: { key: "review", before: "before", after: "after" },
  };
}

it("エージェントがファイルを追加して10万件を超えてもパスの合計が小さければ一覧を保持する", () => {
  const views = new Views();
  const paths = Array.from(
    { length: 100_000 },
    (_, index) => `packages/lib/entry${index}.ts`,
  );
  const snapshot = review([...paths, "active.ts", "extra.ts"]);
  views.remember("alpha", snapshot);
  expect(views.take("alpha")).toEqual(snapshot);
  expect(views.take("alpha")).toBeUndefined();
});

it("切替先のない画面は保持せず、変更一覧が1万件を越えた場合は以前の比較も復元しない", () => {
  const views = new Views();
  const snapshot = review([]);
  views.remember("", snapshot);
  expect(views.take("")).toBeUndefined();
  views.remember("alpha", {
    ...snapshot,
    comparison: { key: "boundary", changes: deleted(10_000, 10) },
  });
  expect(views.take("alpha")?.comparison?.changes).toHaveLength(10_000);
  views.remember("alpha", snapshot);
  views.remember("alpha", {
    ...snapshot,
    comparison: {
      key: "overflow",
      changes: deleted(10_000, 10),
      unsupportedPaths: ["invalid path"],
    },
  });
  expect(views.take("alpha")).toBeUndefined();
});

it("ファイル数が少なくても長いパスの保存容量に上限を設ける", () => {
  const views = new Views();
  const longPaths = Array<string>(20_000).fill("a".repeat(512));
  views.remember("alpha", review(longPaths));
  expect(views.take("alpha")).toBeUndefined();
});

it("非表示の画面は古い順にキャッシュから除き、再表示した画面の分は容量を解放する", () => {
  const views = new Views();
  for (const name of ["first", "second", "third", "last"]) {
    views.remember(name, review(Array<string>(50_000).fill("x".repeat(100))));
  }
  expect(views.take("first")).toBeUndefined();
  expect(views.take("last")).toBeDefined();
  views.remember("new", review(Array<string>(50_000).fill("y".repeat(100))));
  expect(views.take("third")).toBeDefined();
});

function deleted(count: number, length: number) {
  const prefix = "d".repeat(length);
  return Array.from({ length: count }, (_, i) => {
    const path = prefix + i;
    return { status: "D", path, oldPath: path };
  });
}

it("比較先が空でも削除された長いパスが1万件あればキャッシュに残さない", () => {
  const views = new Views();
  const empty = review([]);
  views.remember("alpha", empty);
  views.remember("alpha", {
    ...empty,
    comparison: { key: "deletions", changes: deleted(10_000, 2_000) },
  });
  expect(views.take("alpha")).toBeUndefined();
  views.remember("alpha", empty);
  expect(views.take("alpha")).toBeDefined();
});

it("一覧のパスと改名前後の両パスを画面ごとの容量に合算する", () => {
  const views = new Views();
  const changes = Array.from({ length: 5_000 }, (_, i) => ({
    status: "R",
    path: "a".repeat(600) + i,
    oldPath: "b".repeat(600) + i,
  }));
  views.remember("alpha", {
    ...review(changes.map((change) => change.path)),
    comparison: { key: "renames", changes },
  });
  expect(views.take("alpha")).toBeUndefined();
});

it("差分のパスで共有容量が埋まったら古い一覧からキャッシュを削除する", () => {
  const views = new Views();
  for (const name of ["first", "second"]) {
    views.remember(name, review(Array<string>(50_000).fill("x".repeat(130))));
  }
  views.remember("third", {
    ...review([]),
    comparison: { key: "deletions", changes: deleted(5_000, 600) },
  });
  expect(views.take("first")).toBeUndefined();
  expect(views.take("second")).toBeDefined();
  expect(views.take("third")).toBeDefined();
});

it("差分の版を識別する文字列もキャッシュの容量に合算する", () => {
  const views = new Views();
  const changes = deleted(10_000, 300).map((change) => ({
    ...change,
    version: "v".repeat(350),
  }));
  views.remember("review", {
    ...review([]),
    comparison: { key: "versions", changes },
  });
  expect(views.take("review")).toBeUndefined();
});

it("操作できないパスを含む比較も容量内ならセッションの移動後に復元する", () => {
  const views = new Views();
  const snapshot = review(["active.ts"]);
  const unsupportedPaths = ["bad-\\xff"];
  const state = {
    ...snapshot,
    meta: { ...snapshot.meta, unsupportedPaths },
    comparison: { key: "pair", changes: [], unsupportedPaths },
  };
  views.remember("mixed", state);
  expect(views.take("mixed")?.comparison).toEqual(state.comparison);
  views.remember("large", {
    ...state,
    comparison: {
      ...state.comparison,
      unsupportedPaths: Array<string>(9000).fill("x".repeat(1024)),
    },
  });
  expect(views.take("large")).toBeUndefined();
});
