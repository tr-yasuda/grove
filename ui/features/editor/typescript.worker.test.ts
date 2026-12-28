import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { currentStructurePath, parseStructureTree } from "./structureTree.ts";

const path = "file:///View.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function startWorker() {
  type Reply = { seq: string; res: unknown; err?: { message: string } };
  const worker = globalThis as typeof globalThis & {
    onmessage: (event: MessageEvent) => void;
  };
  vi.stubGlobal("self", worker);
  vi.stubGlobal("onmessage", undefined);
  await import("./typescript.worker.ts");
  const postMessage = vi.fn<(reply: Reply) => void>();
  vi.stubGlobal("postMessage", postMessage);

  worker.onmessage(new MessageEvent("message"));
  worker.onmessage(
    new MessageEvent("message", {
      data: { compilerOptions: { jsx: 1 }, extraLibs: {} },
    }),
  );

  // Monaco 0.58 は言語サービスのメソッドへの要求を $fmr 経由で受け付ける。
  let sequence = 0;
  async function request(method: string, ...args: unknown[]) {
    const req = String(++sequence);
    const reply = deferred<Reply>();
    postMessage.mockImplementationOnce(reply.resolve);
    worker.onmessage(
      new MessageEvent("message", {
        data: { type: 0, vsWorker: 1, req, channel: "default", method, args },
      }),
    );
    const { seq, res, err } = await reply.promise;
    expect(seq).toBe(req);
    expect(err).toBeUndefined();
    return res;
  }

  await request("$initialize", 1);
  return request;
}

it("TypeScript Worker は同期した未保存の本文から宣言と JSX を読み直す", async () => {
  const request = await startWorker();
  const saved = "export function View() { return <Saved />; }";
  await request("$acceptNewModel", {
    url: path,
    lines: [saved],
    EOL: "\n",
    versionId: 1,
  });
  expect(await request("$fmr", "getNavigationTree", [path])).toMatchObject({
    childItems: [{ text: "View", kind: "function" }],
  });
  const tagStart = saved.indexOf("Saved");
  expect(await request("$fmr", "getJsxStructure", [path])).toMatchObject([
    { text: "<Saved>", nameSpan: { start: tagStart, length: "Saved".length } },
  ]);

  await request("$acceptModelChanged", path, {
    changes: [
      {
        range: {
          startLineNumber: 1,
          startColumn: tagStart + 1,
          endLineNumber: 1,
          endColumn: tagStart + "Saved".length + 1,
        },
        text: "Unsaved",
      },
    ],
    eol: "\n",
    versionId: 2,
  });
  expect(await request("$fmr", "getJsxStructure", [path])).toMatchObject([
    {
      text: "<Unsaved>",
      nameSpan: { start: tagStart, length: "Unsaved".length },
    },
  ]);
  await request("$acceptRemovedModel", path);
  expect(await request("$fmr", "getJsxStructure", [path])).toEqual([]);
});

it("分割された namespace と JSX 内の関数をそれぞれのタグと結び付ける", async () => {
  const source = `namespace Panels {
  export function View() {
    if (wide) return <Wide />;
    return <Compact />;
  }
}
<Container>
  {(function menu() { return <Items />; })()}
  {(function footer() { return <Status />; })()}
</Container>;
<Standalone />;
const state = "ready";
namespace Panels {
  export function Fallback() { return <Empty />; }
}`;
  const request = await startWorker();
  await request("$acceptNewModel", {
    url: path,
    lines: source.split("\n"),
    EOL: "\n",
    versionId: 1,
  });
  const declarations = await request("$fmr", "getNavigationTree", [path]);
  const tags = await request("$fmr", "getJsxStructure", [path]);
  const symbols = parseStructureTree(declarations, source.length, tags);
  expect(symbols.map(({ name }) => name)).toEqual([
    "Panels",
    "<Container>",
    "<Standalone>",
    "state",
  ]);
  expect(
    currentStructurePath(symbols, source.indexOf("state")).map(
      ({ name }) => name,
    ),
  ).toEqual(["state"]);
  const tagsAndAncestors = [
    ["Wide", ["Panels", "View"]],
    ["Compact", ["Panels", "View"]],
    ["Items", ["<Container>", "menu"]],
    ["Status", ["<Container>", "footer"]],
    ["Standalone", []],
    ["Empty", ["Panels", "Fallback"]],
  ] as const;
  for (const [tag, ancestors] of tagsAndAncestors) {
    const offset = source.indexOf(`<${tag} `) + 1;
    const currentPath = currentStructurePath(symbols, offset);
    expect(currentPath.map(({ name }) => name)).toEqual([
      ...ancestors,
      `<${tag}>`,
    ]);
    expect(currentPath.at(-1)?.offset).toBe(offset);
  }
});
