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

it("導入先と違うファイルを Prettier の実行ファイルとして渡されたら拒否する", async () => {
  const entry = join(root, "node_modules", "prettier", "package.json");
  expect(await run({ entry })).toEqual({ kind: "configuration" });
});

it("ignore ファイルがなくても node_modules 内のファイルは整形しない", async () => {
  const filename = join(root, "node_modules", "dependency", "index.js");
  expect(await run({ filename })).toEqual({ kind: "ignored" });
});

it("パーサーを推測できない拡張子は適用外と伝える", async () => {
  const filename = join(root, "example.unknown");
  expect(await run({ filename })).toEqual({ kind: "unsupported" });
});

it("未知の拡張子でも設定でパーサーを指定していれば整形できる", async () => {
  const filename = join(root, "example.unknown");
  const config = join(root, ".prettierrc");
  await writeFile(config, '{"parser":"json"}');
  expect(
    await run({
      filename,
      source: '{"answer":42}\n',
      configPaths: [config],
      endOfLine: "lf",
    }),
  ).toEqual({ kind: "formatted", config, text: '{ "answer": 42 }\n' });
});

it.each([
  { extensions: [".elsewhere"], supported: false },
  { extensions: [".fixture"], supported: true },
])(
  "設定のプラグインが対応する拡張子 $extensions から形式を判断する",
  async ({ extensions, supported }) => {
    const config = join(root, ".prettierrc");
    const plugin = join(root, "plugin.mjs");
    await writeFile(
      plugin,
      `export const languages = [{ name: "Fixture JSON", parsers: ["json"], extensions: ${JSON.stringify(extensions)} }];\n`,
    );
    await writeFile(config, JSON.stringify({ plugins: [plugin] }));
    const result = await run({
      filename: join(root, "example.fixture"),
      source: '{"answer":42}\n',
      configPaths: [config],
      endOfLine: "lf",
    });
    expect(result).toEqual(
      supported
        ? { kind: "formatted", config, text: '{ "answer": 42 }\n' }
        : { kind: "unsupported" },
    );
  },
);

it("日本語と設定による字下げで整形結果が UTF-8 で 2 MiB を超えると本文を返さない", async () => {
  const config = join(root, ".prettierrc");
  const tabWidth = 655_360;
  await writeFile(config, JSON.stringify({ tabWidth, printWidth: 2_000_000 }));
  const value = "あ".repeat(300_000);
  const source = `function answer(){\nconst value="${value}";\nreturn value;\n}\n`;
  const formatted = `function answer() {\n${" ".repeat(tabWidth)}const value = "${value}";\n${" ".repeat(tabWidth)}return value;\n}\n`;
  expect(Buffer.byteLength(source, "utf8")).toBeLessThan(1024 * 1024);
  expect(formatted.length).toBeLessThan(2 * 1024 * 1024);
  expect(Buffer.byteLength(formatted, "utf8")).toBeGreaterThan(2 * 1024 * 1024);
  const result = await run({ source, configPaths: [config], endOfLine: "lf" });
  expect(result.kind).toBe("outputLimit");
  expect(result).not.toHaveProperty("text");
});
