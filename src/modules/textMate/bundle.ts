import { lstat, opendir } from "node:fs/promises";
import { basename, join } from "node:path";
import { readExactBytes, sameVersion } from "../git/files.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";

export type TextMateBundleSource = {
  name: string;
  grammars: { name: string; source: string }[];
};

const MAX_SYNTAX_ENTRIES = 256;
const MAX_GRAMMARS = 32;
const MAX_GRAMMAR_BYTES = 512 * 1024;
const MAX_BUNDLE_BYTES = 1024 * 1024;
const grammarFile = /\.(?:tmlanguage(?:\.json)?|plist|json)$/i;

export async function readTextMateBundle(
  directory: string,
): Promise<TextMateBundleSource> {
  const name = basename(directory);
  if (!/\.tmbundle$/i.test(name))
    throw Error(".tmbundle フォルダーを選択してください。");
  const grammars: TextMateBundleSource["grammars"] = [];
  const changed = () => Error("読み込み中に TextMate の文法が変わりました。");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  await withWorktreeDirectory(directory, "Syntaxes", async (folder) => {
    let remainingBytes = MAX_BUNDLE_BYTES;
    let inspected = 0;
    const entries = await opendir(folder.path);
    for await (const entry of entries) {
      if (++inspected > MAX_SYNTAX_ENTRIES)
        throw Error("Syntaxes の項目数が上限を超えています。");
      if (!grammarFile.test(entry.name)) continue;
      if (grammars.length >= MAX_GRAMMARS)
        throw Error("TextMate の文法の数が上限を超えています。");
      const file = await folder.openRegularFile(entry.name);
      try {
        const stat = await file.stat();
        if (stat.size === 0) throw Error("空の TextMate 文法があります。");
        if (stat.size > Math.min(remainingBytes, MAX_GRAMMAR_BYTES))
          throw Error("TextMate の文法が読み込み上限を超えています。");
        const bytes = await readExactBytes(file, stat.size, changed);
        if (!sameVersion(await lstat(join(folder.path, entry.name)), stat))
          throw changed();
        grammars.push({ name: entry.name, source: decoder.decode(bytes) });
        remainingBytes -= bytes.length;
      } finally {
        await file.close();
      }
    }
  });
  if (grammars.length === 0)
    throw Error("Syntaxes に TextMate の文法が見つかりません。");
  grammars.sort((left, right) => left.name.localeCompare(right.name));
  return { name, grammars };
}
