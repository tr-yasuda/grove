import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readWorktreeLocation } from "../editor/location.ts";
import { expect, test, vi } from "vitest";
import { CallHierarchySearch } from "./callHierarchy.ts";

test("別の枝から同じ依存先をたどっても、表示する項目は探索全体で千件までに抑える", () => {
  const search = new CallHierarchySearch(
    "/project",
    { path: "Main.java", text: "", lines: [""] },
    undefined,
    true,
  );
  const candidates = Array.from({ length: 100 }, (_, index) => ({
    key: String(index),
    node: {
      name: "method" + index,
      path: "lib.jar/Library.class",
      external: true as const,
      sites: [],
    },
  }));
  for (let branch = 0; branch < 10; branch++) {
    const result = search.accept({ candidates, excluded: false });
    expect(result.kind).toBe("calls");
    expect(result.kind === "calls" && result.items).toHaveLength(100);
  }
  expect(search.accept({ candidates, excluded: false }).kind).toBe("limit");
});

test("BOM と混在改行を含む保存済みのファイルでも呼び出し行を開き、外部編集後は移動しない", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-hierarchy-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const path = "main.go";
  const disk = join(cwd, path);
  await writeFile(disk, "\uFEFFpackage main\rfunc main() { run() }\r\n");
  const text = "package main\nfunc main() { run() }\n";
  const search = new CallHierarchySearch(
    cwd,
    { path, text, lines: text.split("\n") },
    undefined,
    false,
  );
  const range = {
    start: { line: 1, character: 14 },
    end: { line: 1, character: 17 },
  };
  const name = {
    start: { line: 1, character: 5 },
    end: { line: 1, character: 9 },
  };
  const item = {
    name: "main",
    kind: 12,
    uri: pathToFileURL(disk).href,
    range: name,
    selectionRange: name,
  };
  const result = await search.collect(
    [
      {
        from: item,
        fromRanges: [
          range,
          { start: { line: 3, character: 0 }, end: { line: 3, character: 3 } },
        ],
      },
    ],
    "incoming",
    undefined,
    Date.now(),
    search.controller.signal,
  );
  expect(result?.candidates[0]?.node.sites).toHaveLength(1);
  const site = result?.candidates[0]?.node.sites[0];
  expect(site?.text).toBe("func main() { run() }");
  const location = {
    session: "test",
    path,
    version: site?.target.version,
    line: 2,
    column: 15,
  };
  expect(await readWorktreeLocation(cwd, location)).toBeDefined();
  await writeFile(disk, text);
  expect(await readWorktreeLocation(cwd, location)).toBeUndefined();
});

test("改行が多い別ファイルで行数の予算を超えたら後続のファイルを部分結果として扱う", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-hierarchy-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const paths = ["first.go", "second.go"].map((name) => join(cwd, name));
  for (const path of paths)
    await writeFile(path, "func run() {}" + "\n".repeat(60_000));
  const search = new CallHierarchySearch(
    cwd,
    { path: "main.go", text: "", lines: [""] },
    undefined,
    false,
  );
  const range = {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 8 },
  };
  const entries = paths.map((path) => ({
    name: "run",
    kind: 12,
    uri: pathToFileURL(path).href,
    range,
    selectionRange: range,
  }));
  const modified = Math.max(
    ...(await Promise.all(
      paths.map(async (path) => (await stat(path)).ctimeMs),
    )),
  );
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(modified));
  const result = await search.collect(
    entries,
    "prepare",
    undefined,
    Date.now(),
    search.controller.signal,
  );
  expect(result?.candidates.map((item) => item.node.path)).toEqual([
    "first.go",
  ]);
  expect(result?.excluded).toBe(true);
});

test("依存先の呼び出しは親の本文で照合し、表示できない依存先を除いて部分結果を返す", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-hierarchy-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const path = "Main.java";
  const text = "int f() { return Math.abs(-1); }";
  await writeFile(join(cwd, path), text);
  const search = new CallHierarchySearch(
    cwd,
    { path, text, lines: [text] },
    undefined,
    true,
  );
  const span = (start: number, end: number) => ({
    start: { line: 0, character: start },
    end: { line: 0, character: end },
  });
  const method = {
    name: "f",
    kind: 6,
    uri: pathToFileURL(join(cwd, path)).href,
    range: span(4, 5),
    selectionRange: span(4, 5),
  };
  const signal = search.controller.signal;
  const roots = await search.collect(
    [method],
    "prepare",
    undefined,
    Date.now(),
    signal,
  );
  const caller = roots?.candidates[0]?.item;
  const external = {
    ...method,
    name: "abs",
    detail: "Math",
    uri: "jdt://contents/lib.jar/Math.class?=app",
  };
  const result = await search.collect(
    [
      { to: external, fromRanges: [span(22, 25)] },
      { to: { ...external, name: "missing" }, fromRanges: [] },
      {
        to: { ...external, selectionRange: span(10, 11) },
        fromRanges: [span(10, 11)],
      },
      {
        to: { ...external, uri: "jdt://contents/../../invalid?=app" },
        fromRanges: [],
      },
    ],
    "outgoing",
    caller,
    Date.now(),
    signal,
  );
  expect(result?.excluded).toBe(true);
  expect(result?.candidates.map((item) => item.node)).toEqual([
    {
      name: "abs",
      detail: "Math",
      path: "lib.jar/Math.class",
      external: true,
      sites: [
        {
          target: { path, range: span(22, 25), version: expect.any(String) },
          text,
          previewRange: { start: 22, end: 25 },
        },
      ],
    },
  ]);
});

test("呼び出し箇所は重複を数えず一候補百件に収め、末尾の絵文字を途中で切らない", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-hierarchy-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const path = "main.go";
  const text = "x".repeat(239) + "😀end";
  await writeFile(join(cwd, path), text);
  const search = new CallHierarchySearch(
    cwd,
    { path, text, lines: [text] },
    undefined,
    false,
  );
  const span = (start: number) => ({
    start: { line: 0, character: start },
    end: { line: 0, character: start + 1 },
  });
  const from = {
    name: "x",
    kind: 12,
    uri: pathToFileURL(join(cwd, path)).href,
    range: span(0),
    selectionRange: span(0),
  };
  const result = await search.collect(
    [
      { from, fromRanges: Array.from({ length: 100 }, (_, i) => span(i)) },
      { from, fromRanges: [span(99), span(100)] },
    ],
    "incoming",
    undefined,
    Date.now(),
    search.controller.signal,
  );
  const sites = result?.candidates[0]?.node.sites;
  expect(sites).toHaveLength(100);
  expect(sites?.[0]?.text).toBe("x".repeat(239) + "…");
  expect(result?.excluded).toBe(true);
  expect(
    await search.collect(
      null,
      "prepare",
      undefined,
      Date.now(),
      search.controller.signal,
    ),
  ).toEqual({ candidates: [], excluded: false });
  expect(
    await search.collect(
      {},
      "prepare",
      undefined,
      Date.now(),
      search.controller.signal,
    ),
  ).toBeUndefined();
});
