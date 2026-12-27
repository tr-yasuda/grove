import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { captureComparisonScreenshot } from "./captureComparisonScreenshot.ts";

it(
  "固定した親を作業ツリーのルートと照合してから PNG を読む",
  { skip: process.platform !== "linux" },
  async () => {
    const checkout = realpathSync(
      mkdtempSync(join(tmpdir(), "grove-fixed-png-parent-")),
    );
    try {
      const path = "results/checkout/screen.png";
      mkdirSync(join(checkout, "results", "checkout"), { recursive: true });
      writeFileSync(
        join(checkout, path),
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      );
      const expected = lstatSync(checkout, { bigint: true });
      const wrongDirectory = lstatSync(join(checkout, "results"), {
        bigint: true,
      });
      const first = await captureComparisonScreenshot(
        checkout,
        path,
        (root) => {
          expect([root.dev, root.ino, root.birthtimeNs]).toEqual([
            expected.dev,
            expected.ino,
            expected.birthtimeNs,
          ]);
        },
      );
      expect(first.status).toBe("saved");
      expect(
        await captureComparisonScreenshot(checkout, path, (root) => {
          if (root.ino !== wrongDirectory.ino)
            throw Error("開始時と異なる作業先です。");
        }),
      ).toEqual({ status: "changed" });
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  },
);
