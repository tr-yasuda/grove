import { constants } from "node:fs";
import {
  access,
  mkdir,
  realpath,
  rm,
  stat,
  writeFile,
  mkdtemp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  checkoutEntryStat,
  checkedRegularFile,
  fileIdentity,
  readCheckedBytes,
} from "../git/files.ts";

const EDITOR_CONFIG_MAX_BYTES = 1024 * 1024;
const SHFMT_CONFIG_LINE_MAX_BYTES = 64 * 1024;
const SHFMT_CONFIG_VALUE_MAX_BYTES = 4096;
export class ShfmtConfigLimit extends Error {}

function isWithin(root: string, path: string) {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`);
}

export async function findShfmt(cwd: string, repository: string) {
  const source = await realpath(repository);
  const excluded = [cwd, source];
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, "shfmt");
    if (excluded.some((checkout) => isWithin(checkout, candidate))) continue;
    try {
      const resolvedDirectory = await realpath(directory);
      if (excluded.some((checkout) => isWithin(checkout, resolvedDirectory)))
        continue;
      const executable = await realpath(join(resolvedDirectory, "shfmt"));
      if (excluded.some((checkout) => isWithin(checkout, executable))) continue;
      const version = await stat(executable);
      if (!version.isFile()) continue;
      await access(executable, constants.X_OK);
      return { executable, identity: fileIdentity(version) };
    } catch {
      continue;
    }
  }
}

type EditorConfig = Awaited<ReturnType<typeof checkedRegularFile>>;

// shfmt uses mvdan.cc/editorconfig. Its root property belongs to the
// preamble and may use ":" or a trailing comment. Formatting options and
// glob matching are left to shfmt inside the temporary copy.
function stopsConfigSearch(bytes: Buffer) {
  let root = false;
  for (const line of bytes.toString("utf8").split("\n")) {
    if (Buffer.byteLength(line) >= SHFMT_CONFIG_LINE_MAX_BYTES) break;
    const hash = line.indexOf(" #");
    const comment = hash === -1 ? line.indexOf(" ;") : hash;
    const content = (comment === -1 ? line : line.slice(0, comment)).replace(
      /^\p{White_Space}+|\p{White_Space}+$/gu,
      "",
    );
    if (content.length > 2 && content.startsWith("[") && content.endsWith("]"))
      break;
    const value = /^root\p{White_Space}*[:=]\p{White_Space}*(.*)$/isu.exec(
      content,
    )?.[1];
    if (
      value !== undefined &&
      Buffer.byteLength(value) <= SHFMT_CONFIG_VALUE_MAX_BYTES
    )
      root = value.toLowerCase() === "true";
  }
  return root;
}

export async function shfmtConfigs(cwd: string, path: string) {
  const configs: EditorConfig[] = [];
  let remaining = EDITOR_CONFIG_MAX_BYTES;
  for (let directory = dirname(path); ; directory = dirname(directory)) {
    const configPath = join(directory, ".editorconfig");
    if (await checkoutEntryStat(cwd, configPath)) {
      const config = await checkedRegularFile(cwd, configPath);
      remaining -= config.stat.size;
      if (remaining < 0) throw new ShfmtConfigLimit();
      configs.push(config);
      if (stopsConfigSearch(await readCheckedBytes(config))) return configs;
    }
    if (directory === ".") return configs;
  }
}

export async function snapshotShfmtConfigs(
  cwd: string,
  path: string,
  configs: EditorConfig[],
) {
  const root = await mkdtemp(join(tmpdir(), "grove-shfmt-"));
  const worktreeCopy = join(root, "worktree");
  const filename = join(worktreeCopy, path);
  try {
    // shfmt searches parent directories until a root EditorConfig. The
    // synthetic parent prevents it from reading host or temporary settings.
    await writeFile(join(root, ".editorconfig"), "root = true\n");
    await mkdir(dirname(filename), { recursive: true });
    for (const config of configs) {
      const copy = join(worktreeCopy, relative(cwd, config.file));
      await writeFile(copy, await readCheckedBytes(config));
    }
    return { root, worktreeCopy, filename };
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}
