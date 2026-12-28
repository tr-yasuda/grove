import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  checkedRegularFile,
  checkoutEntryStat,
  fileIdentity,
  readCheckedBytes,
} from "../git/files.ts";
import { text } from "../git/validation.ts";

const MAX_LOMBOK_CONFIG_BYTES = 64 * 1024;
const MAX_CONFIG_ANCESTOR_DIRECTORIES = 64;

type ConfigFile = { path: string; content: string; version: string };
export type LombokConfigFailure =
  | "configImport"
  | "configOutside"
  | "configUnreadable";
export type LombokConfiguration =
  | { kind: "configuration"; files: ConfigFile[] }
  | { kind: LombokConfigFailure };

function configBoundaries(content: string) {
  let stopBubbling = false;
  // These line boundaries and ASCII whitespace match the pinned Lombok parser.
  for (const raw of content.split(/\r\n?|[\n\u0085\u2028\u2029]/u)) {
    const line = raw.replace(/^[\t ]+|[\t ]+$/gu, "");
    if (/^import[\t\v\f ]+/u.test(line)) return { imports: true } as const;
    const normalizedKey = line.replace(/[İı]/gu, "i");
    if (
      /^clear[\t\v\f ]+/u.test(line) &&
      /^clear[\t\v\f ]+config\.stopBubbling$/iu.test(normalizedKey)
    )
      stopBubbling = false;
    const stop = /^config\.stopBubbling[\t\v\f ]*=[\t\v\f ]*(.*)$/iu.exec(
      normalizedKey,
    )?.[1];
    if (stop !== undefined) stopBubbling = /^true$/iu.test(stop);
  }
  return { imports: false, stopBubbling } as const;
}

export async function readLombokConfiguration(
  cwd: string,
  path: string,
): Promise<LombokConfiguration> {
  const files: ConfigFile[] = [];
  let directory = dirname(path);
  try {
    for (let depth = 0; depth < MAX_CONFIG_ANCESTOR_DIRECTORIES; depth++) {
      const config = join(directory, "lombok.config");
      if (await checkoutEntryStat(cwd, config)) {
        const target = await checkedRegularFile(cwd, config);
        if (target.stat.size > MAX_LOMBOK_CONFIG_BYTES)
          return { kind: "configUnreadable" };
        const content = text(await readCheckedBytes(target));
        const boundaries = configBoundaries(content);
        if (boundaries.imports) return { kind: "configImport" };
        files.push({
          path: config,
          content,
          version: fileIdentity(target.stat),
        });
        if (boundaries.stopBubbling) return { kind: "configuration", files };
      }
      if (directory === ".")
        return (await outsideConfiguration(cwd))
          ? { kind: "configOutside" }
          : { kind: "configuration", files };
      directory = dirname(directory);
    }
  } catch {
    return { kind: "configUnreadable" };
  }
  return { kind: "configUnreadable" };
}

async function outsideConfiguration(cwd: string) {
  for (let directory = dirname(cwd); ; directory = dirname(directory)) {
    try {
      await lstat(join(directory, "lombok.config"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (directory === dirname(directory)) return false;
  }
}

export function sameLombokConfiguration(
  before: ConfigFile[],
  after: ConfigFile[],
) {
  return (
    before.length === after.length &&
    before.every((file, index) => {
      const current = after[index];
      return (
        file.path === current.path &&
        file.version === current.version &&
        file.content === current.content
      );
    })
  );
}
