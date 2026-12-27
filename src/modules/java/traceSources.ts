import { isUtf8 } from "node:buffer";
import { gitReadLocal, gitReadLocalText } from "../git/cli.ts";
import {
  assertEditorSize,
  revision,
  text,
  validatePath,
} from "../git/validation.ts";

const MAX_SOURCE_CANDIDATES = 256;

export async function findJavaTraceSources(
  cwd: string,
  commitChoice: string | undefined,
  sourceTail: string,
  moduleName?: string,
  { signal, sourceRoot }: { signal?: AbortSignal; sourceRoot?: string } = {},
) {
  signal?.throwIfAborted();
  if (sourceRoot !== undefined) validatePath(sourceRoot);
  validatePath(sourceTail);
  const choice = commitChoice === undefined ? "HEAD" : revision(commitChoice);
  const commit = revision(
    await gitReadLocalText(
      cwd,
      ["rev-parse", "--verify", "--end-of-options", choice + "^{commit}"],
      { signal },
    ),
  );
  if (commitChoice !== undefined && commit !== commitChoice)
    throw Error("コミット ID を指定してください。");

  const entries = await gitReadLocal(
    cwd,
    [
      "ls-tree",
      "-rz",
      "--full-tree",
      commit,
      ...(sourceRoot ? ["--", sourceRoot] : []),
    ],
    { signal },
  );
  const sourcePaths: string[] = [];
  let truncated = false;
  for (const { path } of regularTreeFiles(entries)) {
    if (path !== sourceTail && !path.endsWith("/" + sourceTail)) continue;
    if (sourcePaths.length === MAX_SOURCE_CANDIDATES) {
      truncated = true;
      break;
    }
    sourcePaths.push(path);
  }
  const limit = truncated ? { truncated } : {};
  if (!moduleName || !sourcePaths.length)
    return { commit, sourcePaths, unverifiedModulePaths: [], ...limit };

  const descriptorPaths = new Map<string, string>();
  for (const path of sourcePaths) {
    const sourceRoot = path.slice(0, -sourceTail.length);
    descriptorPaths.set(sourceRoot + "module-info.java", path);
  }
  const descriptors = await gitReadLocal(
    cwd,
    ["ls-tree", "-z", "--full-tree", commit, "--", ...descriptorPaths.keys()],
    { signal },
  );
  const descriptorIds = new Map<string, string>();
  for (const { path, id } of regularTreeFiles(descriptors)) {
    const source = descriptorPaths.get(path);
    if (source) descriptorIds.set(source, id);
  }

  const declaredNames = await readModuleNames(
    cwd,
    new Set(descriptorIds.values()),
    signal,
  ).catch(() => undefined);
  signal?.throwIfAborted();
  const matching: string[] = [];
  const unverifiedModulePaths: string[] = [];
  for (const path of sourcePaths) {
    const id = descriptorIds.get(path);
    const declared = id ? declaredNames?.get(id) : undefined;
    // A named module may include test sources from another root via --patch-module.
    if (!declared) unverifiedModulePaths.push(path);
    else if (declared === moduleName) matching.push(path);
  }
  return { commit, sourcePaths: matching, unverifiedModulePaths, ...limit };
}

function* regularTreeFiles(entries: Buffer) {
  for (let start = 0; start < entries.length;) {
    const end = entries.indexOf(0, start);
    if (end < 0) throw Error("Git のパス一覧が途中で途切れました。");
    const bytes = entries.subarray(start, end);
    start = end + 1;
    if (!isUtf8(bytes)) continue;
    const entry = bytes.toString("utf8");
    const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry);
    if (blob)
      yield { path: entry.slice(blob[0].length), id: revision(blob[1]) };
  }
}

async function readModuleNames(
  cwd: string,
  descriptorIds: Set<string>,
  signal?: AbortSignal,
) {
  const names = new Map<string, string>();
  if (!descriptorIds.size) return names;

  const listing = await gitReadLocalText(cwd, ["cat-file", "--batch-check"], {
    input: [...descriptorIds].join("\n") + "\n",
    signal,
  });
  const blobs = new Map<string, number>();
  let descriptorBytes = 0;
  for (const row of listing.split("\n")) {
    const match = /^([a-f0-9]+) blob (\d+)$/.exec(row);
    if (!match || !descriptorIds.has(match[1]) || blobs.has(match[1])) continue;
    const size = Number(match[2]);
    try {
      assertEditorSize(descriptorBytes + size);
    } catch {
      continue;
    }
    blobs.set(match[1], size);
    descriptorBytes += size;
  }
  if (!blobs.size) return names;

  const batch = await gitReadLocal(cwd, ["cat-file", "--batch"], {
    input: [...blobs.keys()].join("\n") + "\n",
    signal,
  });
  let offset = 0;
  for (const [id, size] of blobs) {
    const newline = batch.indexOf(10, offset);
    if (newline < 0) throw Error("Git の応答が途中で途切れました。");
    const header = batch.toString("ascii", offset, newline);
    offset = newline + 1;
    if (header === id + " missing") continue;
    if (header !== id + " blob " + size || batch[offset + size] !== 10)
      throw Error("Git のモジュール宣言を確認できません。");
    const body = batch.subarray(offset, offset + size);
    offset += size + 1;
    try {
      const name = declaredModuleName(text(body));
      if (name) names.set(id, name);
    } catch {
      // An unreadable descriptor leaves only its own candidates unverified.
    }
  }
  if (offset !== batch.length) throw Error("Git の応答が不正です。");
  return names;
}

function declaredModuleName(source: string) {
  // Java translates Unicode escapes before recognizing comments and literals.
  if (source.includes('"""') || /\\u+[0-9a-f]{4}/i.test(source)) return;
  const code = source.replace(
    /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\(?:[\s\S]|$)|[^"\\])*(?:"|$)|'(?:\\(?:[\s\S]|$)|[^'\\])*(?:'|$)/g,
    " ",
  );
  const keyword = /\bmodule(?=\s+[\p{L}\p{Nl}\p{Pc}\p{Sc}])/u.exec(code);
  if (!keyword) return;
  const declaration =
    /^\s*([\p{L}\p{M}\p{N}\p{Pc}\p{Sc}\p{Cf}]+(?:\s*\.\s*[\p{L}\p{M}\p{N}\p{Pc}\p{Sc}\p{Cf}]+)*)\s*\{/u.exec(
      code.slice(keyword.index + keyword[0].length),
    );
  return declaration?.[1].replace(/\s+/g, "");
}
