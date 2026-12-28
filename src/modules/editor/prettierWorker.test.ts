import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installPrettierFixture } from "../../../test/fixtures/editorPrettier.ts";
import type { PrettierRequest } from "./prettierProcess.ts";

let root: string;
let response: string;
vi.mock("node:fs", async (load) => ({
  ...(await load<typeof import("node:fs")>()),
  createWriteStream: (_: string, options: { fd: number }) => {
    if (options.fd !== 3) throw Error("整形結果専用の出力先が必要です。");
    return new Writable({
      write(chunk, _encoding, done) {
        response += chunk.toString();
        done();
      },
    });
  },
}));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "grove-prettier-pipe-"));
  await installPrettierFixture(root);
  response = "";
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

async function run(options: Partial<PrettierRequest>) {
  const filename = join(root, "example.js");
  const local = createRequire(filename);
  const request: PrettierRequest = {
    filename,
    entry: local.resolve("prettier"),
    version: local("prettier").version,
    source: "\uFEFFconst 説明={v:1};\r\n",
    configPaths: [],
    ignorePaths: [],
    endOfLine: "crlf",
    ...options,
  };
  const bytes = Buffer.from(JSON.stringify(request));
  const split = bytes.indexOf("説") + 1;
  const input = Readable.from(
    [bytes.subarray(0, split), bytes.subarray(split)],
    { objectMode: false },
  );
  vi.spyOn(process, "stdin", "get").mockReturnValue(
    input as NodeJS.ReadStream & { fd: 0 },
  );
  await import("./prettierWorker.ts");
  return JSON.parse(response);
}

it("分割された下書きの日本語、BOM、改行を保持し、確認済み設定を使う", async () => {
  const config = join(root, ".prettierrc");
  await writeFile(config, '{"semi": false, "endOfLine": "lf"}');
  expect(await run({ configPaths: [config] })).toEqual({
    kind: "formatted",
    config,
    text: "\uFEFFconst 説明 = { v: 1 }\r\n",
  });
});
it("承認後に検出した別の設定を適用しない", async () => {
  await writeFile(join(root, ".prettierrc"), "{}");
  expect(
    await run({ configPaths: [join(root, "prettier.config.js")] }),
  ).toEqual({ kind: "configuration" });
});
it("承認したツールの版が変わっていたら本文を返さない", async () => {
  expect(await run({ version: "unavailable" })).toEqual({
    kind: "configuration",
  });
});
it("除外指定に該当したファイルを整形しない", async () => {
  const ignore = join(root, ".prettierignore");
  await writeFile(ignore, "example.js\n");
  expect(await run({ ignorePaths: [ignore] })).toEqual({ kind: "ignored" });
});
