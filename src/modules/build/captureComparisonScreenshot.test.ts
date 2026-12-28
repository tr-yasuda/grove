import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  captureComparisonScreenshot,
  screenshotDestinationProblem,
} from "./captureComparisonScreenshot.ts";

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

it(
  "開始時と同じ作業先でも画像ファイルが読み取り前に置換されたら保存しない",
  { skip: process.platform !== "linux" },
  async ({ onTestFinished }) => {
    const checkout = realpathSync(
      mkdtempSync(join(tmpdir(), "grove-replaced-png-")),
    );
    onTestFinished(() => rmSync(checkout, { recursive: true, force: true }));
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    writeFileSync(join(checkout, "capture.png"), png);
    writeFileSync(join(checkout, "new-capture.png"), png);
    expect(
      await captureComparisonScreenshot(checkout, "capture.png", () => {
        renameSync(
          join(checkout, "new-capture.png"),
          join(checkout, "capture.png"),
        );
      }),
    ).toEqual({ status: "changed" });
  },
);

it("保存先の種類を識別し、リンクや上限超過の画像を取得しない", async ({
  onTestFinished,
}) => {
  const checkout = realpathSync(
    mkdtempSync(join(tmpdir(), "grove-png-outputs-")),
  );
  onTestFinished(() => rmSync(checkout, { recursive: true, force: true }));
  const verifyRoot = () => {
    throw new Error("Unexpected attempt to read PNG");
  };
  expect(screenshotDestinationProblem(checkout, "output.png")).toBeUndefined();
  expect(
    await captureComparisonScreenshot(checkout, "output.png", verifyRoot),
  ).toEqual({ status: "missing" });

  const original = join(checkout, "existing.png");
  writeFileSync(original, "preserve existing data");
  expect(screenshotDestinationProblem(checkout, "existing.png")).toBe("exists");
  linkSync(original, join(checkout, "hard-link.png"));
  symlinkSync(original, join(checkout, "symbolic-link.png"));
  mkdirSync(join(checkout, "as-directory.png"));
  for (const path of [
    "existing.png",
    "hard-link.png",
    "symbolic-link.png",
    "as-directory.png",
    "existing.png/child.png",
  ]) {
    expect(screenshotDestinationProblem(checkout, path)).toBe("unsafe");
    expect(
      await captureComparisonScreenshot(checkout, path, verifyRoot),
    ).toEqual({ status: "unsafe" });
  }

  const large = join(checkout, "large.png");
  writeFileSync(large, "");
  truncateSync(large, 2 * 1024 * 1024 + 1);
  expect(
    await captureComparisonScreenshot(checkout, "large.png", verifyRoot),
  ).toEqual({ status: "tooLarge" });
});
