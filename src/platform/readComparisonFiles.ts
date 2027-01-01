import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { readCheckedBytes, sameVersion } from "../modules/git/files.ts";
import { assertEditorSize, text } from "../modules/git/validation.ts";

async function checkCanonicalPath(path: string) {
  const absolute = resolve(path);
  const canonical = await realpath(path);
  // macOS の /tmp と /var/folders は /private 配下へのシステムリンクを通る。
  const systemAlias =
    process.platform === "darwin" &&
    /^\/(?:tmp|var|etc)(?:\/|$)/u.test(absolute) &&
    canonical === "/private" + absolute;
  if (canonical !== absolute && !systemAlias)
    throw Error("比較にはリンクではない通常ファイルを指定してください。");
}

export function comparisonPathPrefixes(
  path: string,
  separator: "/" | "\\" = sep,
) {
  // 末尾の実体パスだけでは link/../file の途中で通ったリンクが消える。
  const prefixes: string[] = [];
  const parts = path.split(separator === "\\" ? /[\\/]/u : separator);
  for (const [index, part] of parts.entries()) {
    if (part === ".." && index > 1)
      prefixes.push(parts.slice(0, index).join(separator) || separator);
  }
  return prefixes;
}

async function comparisonFileStat(path: string) {
  for (const prefix of comparisonPathPrefixes(path))
    await checkCanonicalPath(prefix);
  await checkCanonicalPath(path);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1)
    throw Error("比較にはリンクではない通常ファイルを指定してください。");
  return stat;
}

export async function readComparisonFiles(
  paths: readonly string[],
): Promise<{ path: string; text: string }[]> {
  if (paths.length !== 2 && paths.length !== 3)
    throw Error("比較するファイルは2件または3件指定してください。");
  if (!paths.every(isAbsolute))
    throw Error("比較するファイルは絶対パスで指定してください。");

  const snapshots = await Promise.all(
    paths.map(async (file) => {
      const stat = await comparisonFileStat(file);
      assertEditorSize(stat.size);
      return { file, stat };
    }),
  );

  const files: { path: string; text: string }[] = [];
  for (const snapshot of snapshots) {
    const bytes = await readCheckedBytes(snapshot, { verifyEnd: true });
    files.push({ path: snapshot.file, text: text(bytes) });
  }

  for (const { file, stat } of snapshots) {
    const current = await comparisonFileStat(file).catch(() => undefined);
    if (!current || !sameVersion(current, stat))
      throw Error("比較ファイルが読み込み中に変わりました。");
  }
  return files;
}
