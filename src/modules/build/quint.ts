import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { read } from "../git/files.ts";
import { snapshotFile } from "../git/diff.ts";
import { validatePath } from "../git/validation.ts";

const prefix = "quint:";
const local = "./node_modules/.bin/quint";
const modes = ["typecheck", "test", "run"] as const;
export const invariantName = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
const definition = z
  .string()
  .max(512)
  .endsWith(".qnt")
  .refine((value) => !/[\\:\p{Cc}]/u.test(value))
  .transform((value) => {
    validatePath(value);
    return value;
  });
const selection = z.tuple([
  definition,
  invariantName,
  z.enum(modes),
  z.string().regex(/^[0-9a-f]{64}$/),
]);
// Match the repository's short, reproducible TypeScript-based simulation.
const simulation = ["--max-samples=100", "--max-steps=30", "--seed=42"];
export async function quintJobs(
  cwd: string,
  path: string,
  invariant: string,
  before?: string,
) {
  definition.parse(path);
  invariantName.parse(invariant);
  const source = await read(cwd, path);
  if (before !== undefined) {
    // Git may omit ignored files or reuse an assume-unchanged index entry.
    const recorded = await snapshotFile(cwd, before, path);
    if (!recorded.exists || recorded.text !== source)
      throw Error(
        "仕様が実行前の版と一致しません。Git の除外設定や変換を確認して再取得してください。",
      );
  }
  const exe = await access(join(cwd, local)).then(
    () => local,
    () => "quint",
  );
  return modes.map((mode) => {
    const args: string[] = [mode, "./" + path];
    if (mode !== "typecheck") args.push("--backend=typescript");
    if (mode === "run") args.push("--invariant=" + invariant, ...simulation);
    const digest = createHash("sha256")
      .update(JSON.stringify([exe, args, source]))
      .digest("hex");
    const key = prefix + JSON.stringify([path, invariant, mode, digest]);
    const command = [
      exe,
      ...args.map((arg) =>
        /^[\w./=-]+$/.test(arg) ? arg : JSON.stringify(arg),
      ),
    ].join(" ");
    return { key, command, exe, args, mode, path };
  });
}

export function isQuintJob(key: string) {
  return key.startsWith(prefix);
}

export async function resolveQuintJob(
  cwd: string,
  key: string,
  before: string,
) {
  if (!isQuintJob(key)) throw Error("Quint の検査を選択してください。");
  const [path, invariant] = selection.parse(
    JSON.parse(key.slice(prefix.length)),
  );
  const job = (await quintJobs(cwd, path, invariant, before)).find(
    (candidate) => candidate.key === key,
  );
  if (!job)
    throw Error("Quint の定義かコマンドが変わりました。再取得してください。");
  return job;
}
