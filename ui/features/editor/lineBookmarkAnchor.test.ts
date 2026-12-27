import { expect, it } from "vitest";
import {
  captureLineBookmark,
  locateLineBookmark,
  locateLineBookmarks,
} from "./lineBookmarkAnchor.ts";

it("同じ版の重複行を識別し、記録のない版に行番号だけで移動しない", async () => {
  const content = "\uFEFF目印\r\n準備\r\n目印\r\n";
  const anchor = await captureLineBookmark(content, 3);
  await expect(locateLineBookmark(content, { anchor })).resolves.toBe(3);
  await expect(
    locateLineBookmark("目印\n準備\n", { anchor }),
  ).resolves.toBeUndefined();
});

it("予定版が実際の本文と一致する場合だけ書き込み前に記録した行を使う", async () => {
  const original = "準備\n目印\n片付け";
  const edited = "準備\n目印を更新\n目印";
  const anchor = await captureLineBookmark(original, 2);
  const updated = await captureLineBookmark(edited, 2);
  const prepared = { version: updated.documentVersion, anchor: updated };
  await expect(locateLineBookmark(edited, { anchor, prepared })).resolves.toBe(
    2,
  );
  await expect(
    locateLineBookmark(original, { anchor, prepared }),
  ).resolves.toBe(2);
  await expect(locateLineBookmark(edited, { anchor })).resolves.toBeUndefined();
  await expect(
    locateLineBookmark(edited, {
      anchor,
      prepared: { version: updated.documentVersion },
    }),
  ).resolves.toBeUndefined();
});

it("旧版の本文全体が別の場所に複製された版への移動を拒否する", async () => {
  const original = "準備\n目印\n片付け";
  const anchor = await captureLineBookmark(original, 2);
  await expect(
    locateLineBookmark("準備\n更新\n片付け\n準備\n目印\n片付け", { anchor }),
  ).resolves.toBeUndefined();
});

it("一つの版にある複数のブックマークを同時に照合する", async () => {
  const original = "冒頭\nAa\n後片付け";
  const setup = await captureLineBookmark(original, 2);
  const cleanup = await captureLineBookmark(original, 3);
  const located = await locateLineBookmarks(
    original,
    new Map([
      ["setup", { anchor: setup }],
      ["cleanup", { anchor: cleanup }],
    ]),
  );
  expect(located).toEqual(
    new Map([
      ["setup", 2],
      ["cleanup", 3],
    ]),
  );
});
