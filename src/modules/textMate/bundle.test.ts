import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readTextMateBundle } from "./bundle.ts";

const readGate = vi.hoisted(() => ({
  afterRead: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("../git/files.ts", async (load) => {
  const original = await load<typeof import("../git/files.ts")>();
  return {
    ...original,
    async readExactBytes(...args: Parameters<typeof original.readExactBytes>) {
      const bytes = await original.readExactBytes(...args);
      await readGate.afterRead?.();
      return bytes;
    },
  };
});

let temporary: string;
let bundle: string;
let syntaxes: string;

beforeEach(async () => {
  temporary = await mkdtemp(join(tmpdir(), "grove-textmate-bundle-"));
  bundle = join(temporary, "OCaml.tmbundle");
  syntaxes = join(bundle, "Syntaxes");
  await mkdir(syntaxes, { recursive: true });
});

afterEach(async () => {
  readGate.afterRead = undefined;
  await rm(temporary, { recursive: true, force: true });
});

test("選択したバンドルの Syntaxes 直下から複数の文法を読む", async () => {
  await writeFile(join(syntaxes, "OCaml.plist"), "文法その1");
  await writeFile(join(syntaxes, "Lexer.tmLanguage.json"), "文法その2");
  await mkdir(join(syntaxes, "nested"));
  await writeFile(join(syntaxes, "nested", "Nested.tmLanguage"), "対象外");
  await mkdir(join(bundle, "Commands"));
  await writeFile(join(bundle, "Commands", "Command.tmCommand"), "対象外");
  expect(await readTextMateBundle(bundle)).toEqual({
    name: "OCaml.tmbundle",
    grammars: [
      { name: "Lexer.tmLanguage.json", source: "文法その2" },
      { name: "OCaml.plist", source: "文法その1" },
    ],
  });
});

test("文法のないフォルダーと別種類のバンドルを拒否する", async () => {
  await writeFile(join(syntaxes, "Readme.txt"), "文法なし");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/文法/);
  await expect(readTextMateBundle(temporary)).rejects.toThrow(/\.tmbundle/);
});

test("Syntaxes や個別の文法のリンクを経由しない", async () => {
  await writeFile(join(temporary, "Other.plist"), "別のファイル");
  await symlink(join(temporary, "Other.plist"), join(syntaxes, "Other.plist"));
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/ELOOP/);
  const other = join(temporary, "Another.tmbundle");
  await mkdir(other);
  await symlink(syntaxes, join(other, "Syntaxes"));
  await expect(readTextMateBundle(other)).rejects.toThrow(/実在するフォルダー/);
});

test("空の文法、不正な UTF-8、個別および合計サイズの超過を拒否する", async () => {
  const grammar = join(syntaxes, "One.tmLanguage");
  await writeFile(grammar, "");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/空/);
  await writeFile(grammar, new Uint8Array([0xc3]));
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/utf-8/i);
  await writeFile(grammar, Buffer.alloc(512 * 1024 + 1, 32));
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/上限/);
  const atLimit = Buffer.alloc(512 * 1024, 32);
  await writeFile(grammar, atLimit);
  await writeFile(join(syntaxes, "Two.tmLanguage"), atLimit);
  await writeFile(join(syntaxes, "Three.tmLanguage"), "z");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/上限/);
});

test("調べる項目数と登録する文法数を制限する", async () => {
  for (let index = 0; index < 257; index++)
    await writeFile(join(syntaxes, `ignored-${index}.txt`), "対象外");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/上限/);
  await rm(syntaxes, { recursive: true });
  await mkdir(syntaxes);
  for (let index = 0; index < 33; index++)
    await writeFile(join(syntaxes, `${index}.plist`), "文法");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(/上限/);
});

test("読み込み後に文法ファイルを差し替えたら確認候補を返さない", async () => {
  const path = join(syntaxes, "Sample.tmLanguage");
  await writeFile(path, "以前の内容");
  readGate.afterRead = () => writeFile(path, "置き換わった内容");
  await expect(readTextMateBundle(bundle)).rejects.toThrow(
    /読み込み中に TextMate の文法が変わりました/,
  );
});
