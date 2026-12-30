import { expect, test } from "vitest";
import {
  matchesStageCache,
  parseStageCacheStat,
  type StageCacheStat,
} from "./fileStageStat.ts";

const recorded: StageCacheStat = {
  ctimeNs: 999_900_000_000n,
  mtimeNs: 990_200_000_000n,
  dev: 5n,
  ino: 7n,
  uid: 1000n,
  gid: 100n,
  size: 30n,
};

test("mtimeとctimeが両方ともindexより古くstatが一致すると本文を省略できる", () => {
  expect(matchesStageCache(recorded, { ...recorded }, 1000n)).toBe(true);
});

test("mtimeを保存できてもctimeがindexと同じ秒なら本文を読む", () => {
  const withinIndexSecond = { ...recorded, ctimeNs: 1000_001_000_000n };
  expect(
    matchesStageCache(withinIndexSecond, { ...withinIndexSecond }, 1000n),
  ).toBe(false);
  expect(
    matchesStageCache(
      recorded,
      { ...recorded, ctimeNs: recorded.ctimeNs + 1n },
      1000n,
    ),
  ).toBe(false);
});

test("mtimeがindexと同じ秒ならナノ秒が古くても本文を読む", () => {
  const withinIndexSecond = { ...recorded, mtimeNs: 1000_001_000_000n };
  expect(
    matchesStageCache(withinIndexSecond, { ...withinIndexSecond }, 1000n),
  ).toBe(false);
});

test("Gitが32bitに切り詰めたinodeやサイズは一致とみなさない", () => {
  expect(
    matchesStageCache(
      recorded,
      { ...recorded, ino: recorded.ino + 0x1_0000_0000n },
      1000n,
    ),
  ).toBe(false);
  expect(
    matchesStageCache(
      recorded,
      { ...recorded, size: recorded.size + 0x1_0000_0000n },
      1000n,
    ),
  ).toBe(false);
});

test("Gitのナノ秒が0で実ファイルに小数秒がある場合は本文を読む", () => {
  expect(
    matchesStageCache(
      { ...recorded, mtimeNs: 990_000_000_000n },
      recorded,
      1000n,
    ),
  ).toBe(false);
});

test("Gitが32bitの範囲外や未知のstat形式を返した場合はキャッシュを使わない", () => {
  const fields =
    "  ctime: 999:900000000\n  mtime: 990:200000000\n  dev: 5\tino: 7\n  uid: 1000\tgid: 100\n  size: 30\tflags: 0\n";
  expect(parseStageCacheStat(Buffer.from(fields), 0)?.stat).toEqual(recorded);
  expect(
    parseStageCacheStat(
      Buffer.from(fields.replace("ino: 7", "ino: 4294967303")),
      0,
    ),
  ).toBeUndefined();
  expect(
    parseStageCacheStat(Buffer.from(fields.replace("ctime:", "created:")), 0),
  ).toBeUndefined();
});
