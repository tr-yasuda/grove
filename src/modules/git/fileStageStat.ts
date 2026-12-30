import type { BigIntStats } from "node:fs";
import { lstat } from "node:fs/promises";
import { gitReadLocalText } from "./cli.ts";
import { settleTogether } from "./settle.ts";

const NANOSECONDS_PER_SECOND = 1_000_000_000n;
const MAX_INDEX_STAT_FIELD = 0xffff_ffffn;
const DEBUG_STAT_BYTES = 256;

export type StageCacheStat = Pick<
  BigIntStats,
  "ctimeNs" | "mtimeNs" | "dev" | "ino" | "uid" | "gid" | "size"
>;

export function parseStageCacheStat(output: Buffer, offset: number) {
  // ls-files --debug is for inspection and its format can change. An unknown
  // record disables the optimization without making the path list unavailable.
  const record = output.toString("latin1", offset, offset + DEBUG_STAT_BYTES);
  const fields =
    /^  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: (\d+)\tino: (\d+)\n  uid: (\d+)\tgid: (\d+)\n  size: (\d+)\tflags: [a-f0-9]+\n/.exec(
      record,
    );
  if (!fields) return;
  const values = fields.slice(1).map(BigInt);
  if (values.some((value) => value > MAX_INDEX_STAT_FIELD)) return;
  const [csec, cnsec, msec, mnsec, dev, ino, uid, gid, size] = values;
  if (cnsec >= NANOSECONDS_PER_SECOND || mnsec >= NANOSECONDS_PER_SECOND)
    return;
  return {
    end: offset + fields[0].length,
    stat: {
      ctimeNs: csec * NANOSECONDS_PER_SECOND + cnsec,
      mtimeNs: msec * NANOSECONDS_PER_SECOND + mnsec,
      dev,
      ino,
      uid,
      gid,
      size,
    } satisfies StageCacheStat,
  };
}

export async function stageCacheCutoff(cwd: string) {
  const [index, splitIndex] = await settleTogether([
    gitReadLocalText(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ]),
    gitReadLocalText(cwd, [
      "-c",
      "core.fsmonitor=false",
      "rev-parse",
      "--shared-index-path",
    ]),
  ]);
  if (splitIndex) return;
  const stat = await lstat(index, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) return;
  const oldest = stat.mtimeNs < stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs;
  if (oldest > 0n) return oldest / NANOSECONDS_PER_SECOND;
}

export function matchesStageCache(
  cached: StageCacheStat,
  current: StageCacheStat,
  indexSeconds: bigint,
) {
  // A same-size edit can restore mtime while ctime stays in the same tick
  // on coarse file systems. Require both recorded timestamps to predate the index.
  return (
    cached.mtimeNs > 0n &&
    cached.ctimeNs > 0n &&
    cached.ino > 0n &&
    cached.mtimeNs / NANOSECONDS_PER_SECOND < indexSeconds &&
    cached.ctimeNs / NANOSECONDS_PER_SECOND < indexSeconds &&
    cached.mtimeNs === current.mtimeNs &&
    cached.ctimeNs === current.ctimeNs &&
    cached.dev === current.dev &&
    cached.ino === current.ino &&
    cached.uid === current.uid &&
    cached.gid === current.gid &&
    cached.size === current.size
  );
}
