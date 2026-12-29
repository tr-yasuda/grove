import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readJavaBinary, viewJavaBinary } from "./binaryView.ts";
import { readDecompiledClass } from "./jarArchive.ts";
import { runJavaAnalysis } from "./java.ts";
import { verifiedVineflower } from "./vineflowerTool.ts";

vi.mock(import("./java.ts"), async (original) => ({
  ...(await original()),
  runJavaAnalysis: vi.fn(),
}));
vi.mock(import("./jarArchive.ts"), async (original) => ({
  ...(await original()),
  readDecompiledClass: vi.fn(),
}));
vi.mock(import("./vineflowerTool.ts"), () => ({
  verifiedVineflower: vi.fn(),
}));

let scratch: string;
const bytes = Buffer.from("cafebabe", "hex");
const classVersion = createHash("sha256").update(bytes).digest("hex");

beforeEach(async () => {
  vi.resetAllMocks();
  scratch = await realpath(
    await mkdtemp(join(tmpdir(), "grove-java-preview-test-")),
  );
  await writeFile(join(scratch, "Sample.class"), bytes);
  vi.mocked(verifiedVineflower).mockResolvedValue(Buffer.of(0));
  vi.mocked(runJavaAnalysis).mockResolvedValue("");
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test.each([
  { java: "class Sample { int n() { return 9; } }", partial: false },
  {
    java: "class Sample { /* Grove: Vineflower could not reconstruct this method. */ }",
    partial: true,
  },
])(
  "ツールが出力した Java と部分復元を表示する ($partial)",
  async ({ java, partial }) => {
    vi.mocked(readDecompiledClass).mockResolvedValue(java + "\n");
    const snapshot = await readJavaBinary(scratch, "Sample.class");
    await expect(
      viewJavaBinary(snapshot, { mode: "source", classVersion }),
    ).resolves.toEqual({
      mode: "source",
      text: java,
      partial,
    });
  },
);

test("ツールの失敗と空の復元結果を成功扱いしない", async () => {
  const snapshot = await readJavaBinary(scratch, "Sample.class");
  vi.mocked(runJavaAnalysis).mockRejectedValueOnce(new Error("too large"));
  await expect(
    viewJavaBinary(snapshot, { mode: "source", classVersion }),
  ).rejects.toThrow(/preview limits/u);
  expect(readDecompiledClass).not.toHaveBeenCalled();
  vi.mocked(readDecompiledClass).mockResolvedValueOnce(" \n");
  await expect(
    viewJavaBinary(snapshot, { mode: "source", classVersion }),
  ).rejects.toThrow(/did not produce/u);
});
