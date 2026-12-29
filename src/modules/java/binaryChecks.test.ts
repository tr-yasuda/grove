import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as worktreeFiles from "../git/files.ts";
import { javaBinaryRequest } from "./binaryContract.ts";
import {
  readJavaBinary,
  verifyJavaBinary,
  viewJavaBinary,
} from "./binaryView.ts";

let directory: string;
const classBytes = Buffer.from("cafebabe", "hex");

beforeEach(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "grove-binary-checks-")),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

test.each([
  { path: "Root.class", limitMiB: 8 },
  { path: "Dependencies.jar", limitMiB: 32 },
])(
  "$path が上限を1バイト超えるとファイルを読み込まない",
  async ({ path, limitMiB }) => {
    const read = vi.spyOn(worktreeFiles, "readCheckedBytes");
    const file = join(directory, path);
    await writeFile(file, "");
    await truncate(file, limitMiB * 1024 * 1024 + 1);
    await expect(readJavaBinary(directory, path)).rejects.toThrow(
      `exceeds ${limitMiB} MiB`,
    );
    expect(read).not.toHaveBeenCalled();
  },
);

test.each([Buffer.alloc(0), Buffer.from("not a class")])(
  "クラスファイルのヘッダーを確認できない場合は処理を始めない",
  async (bytes) => {
    await writeFile(join(directory, "Sample.class"), bytes);
    await expect(readJavaBinary(directory, "Sample.class")).rejects.toThrow(
      "Invalid Java class file",
    );
  },
);

test("ファイルの読み込み直後の差し替えも検出する", async () => {
  const file = join(directory, "Sample.class");
  await writeFile(file, classBytes);
  const readCheckedBytes = worktreeFiles.readCheckedBytes;
  vi.spyOn(worktreeFiles, "readCheckedBytes").mockImplementationOnce(
    async (target) => {
      const data = await readCheckedBytes(target);
      await writeFile(file, Buffer.concat([classBytes, Buffer.of(1)]));
      return data;
    },
  );
  await expect(readJavaBinary(directory, "Sample.class")).rejects.toThrow(
    /changed while it was being read/u,
  );
});

test("照合時に別の版なら取得済みの表示を返さない", async () => {
  const file = join(directory, "Sample.class");
  await writeFile(file, classBytes);
  const snapshot = await readJavaBinary(directory, "Sample.class");
  await writeFile(file, Buffer.concat([classBytes, Buffer.of(1)]));
  await expect(
    verifyJavaBinary(directory, "Sample.class", snapshot),
  ).rejects.toThrow(/changed.*Reload/u);
  const newSnapshot = await readJavaBinary(directory, "Sample.class");
  const classVersion = createHash("sha256").update(classBytes).digest("hex");
  await expect(
    viewJavaBinary(newSnapshot, { mode: "source", classVersion }),
  ).rejects.toThrow(/The class changed/u);
});

test("クラスと JAR の違う操作を受け付けない", async () => {
  await writeFile(join(directory, "Sample.class"), classBytes);
  const snapshot = await readJavaBinary(directory, "Sample.class");
  await expect(viewJavaBinary(snapshot, { mode: "entries" })).rejects.toThrow(
    /Select a \.jar/u,
  );
  await expect(
    viewJavaBinary(snapshot, {
      mode: "source",
      archive: { entry: "Sample.class", archiveVersion: "f".repeat(64) },
    }),
  ).rejects.toThrow(/class changed/u);
  await expect(readJavaBinary(directory, "Sample.java")).rejects.toThrow(
    /Select a \.class or \.jar/u,
  );
});

test("エントリー名の制御文字とバックスラッシュを IPC で拒否する", () => {
  const request = (entry: string) => ({
    mode: "bytecode",
    archive: { entry, archiveVersion: "a".repeat(64) },
  });
  expect(
    javaBinaryRequest.safeParse(request("pkg/Sample$Nested.class")).success,
  ).toBe(true);
  expect(
    ["pkg\\Sample.class", "pkg/\nSample.class", "pkg/\u007fSample.class"].map(
      (entry) => javaBinaryRequest.safeParse(request(entry)).success,
    ),
  ).toEqual([false, false, false]);
});
