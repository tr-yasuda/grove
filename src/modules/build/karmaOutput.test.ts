import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, onTestFinished, test, vi } from "vitest";
import * as files from "../git/files.ts";
import { KarmaOutput } from "./karmaOutput.ts";

const candidate = "TESTS-Chrome_Headless.xml";
const valid =
  '<testsuite tests="1" failures="0" errors="0"><testcase name="works"/></testsuite>';
const exec = promisify(execFile);
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, rename: vi.fn(original.rename) };
});

function setup() {
  const output = new KarmaOutput();
  onTestFinished(() => output.close());
  return output;
}

test("実行ごとに空の領域を使い、前回の XML を探しに行かない", async () => {
  const previous = setup();
  await writeFile(join(previous.path, candidate), valid);
  const current = setup();
  expect(current.path).not.toBe(previous.path);
  expect(await current.read()).toEqual({ summary: { status: "missing" } });
  await previous.close();
  await expect(access(previous.path, constants.F_OK)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("2つのブラウザー結果がある出力を取り込まない", async () => {
  const output = setup();
  await writeFile(join(output.path, candidate), valid);
  await writeFile(join(output.path, "TESTS-Other.xml"), valid);
  expect(await output.read()).toEqual({ summary: { status: "multiple" } });
});

test.each(["symbolic", "hard"])(
  "別の出力への %s を拒否し、後片付けで参照先を消さない",
  async (kind) => {
    const output = setup();
    const other = await mkdtemp(join(tmpdir(), "grove-other-test-result-"));
    const externalReport = join(other, candidate);
    onTestFinished(() => rm(other, { recursive: true, force: true }));
    await writeFile(externalReport, valid);
    const file = join(output.path, candidate);
    if (kind === "symbolic") await symlink(externalReport, file);
    else await link(externalReport, file);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await output.close();
    await expect(
      access(externalReport, constants.F_OK),
    ).resolves.toBeUndefined();
  },
);

test("出力ディレクトリーをリンクに置き換えると取り込みと削除を止める", async () => {
  const output = setup();
  const other = await mkdtemp(join(tmpdir(), "grove-other-test-result-"));
  const externalReport = join(other, candidate);
  const relocated = output.path + "-moved";
  onTestFinished(() => rm(other, { recursive: true, force: true }));
  await writeFile(externalReport, valid);
  await rename(output.path, relocated);
  try {
    await symlink(other, output.path);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await expect(output.close()).rejects.toThrow(
      "一時出力先を片付けられませんでした",
    );
    await expect(
      access(externalReport, constants.F_OK),
    ).resolves.toBeUndefined();
  } finally {
    await rm(output.path, { force: true });
    await rename(relocated, output.path);
  }
});

test.skipIf(process.platform !== "linux")(
  "名前付きパイプの入力待ちをしない",
  async () => {
    const output = setup();
    await exec("mkfifo", [join(output.path, candidate)]);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
  },
);

test("512 KiB より大きい XML と無効な UTF-8 を拒否する", async () => {
  const output = setup();
  const file = join(output.path, candidate);
  await writeFile(file, valid);
  await truncate(file, 512 * 1024 + 1);
  expect(await output.read()).toEqual({ summary: { status: "tooLarge" } });
  await writeFile(
    file,
    Buffer.concat([Buffer.from(valid), Buffer.from([0xff])]),
  );
  expect(await output.read()).toEqual({ summary: { status: "invalid" } });
});

test("上限ぴったりのレポートは取り込み、契約外のファイル名は拒否する", async () => {
  const output = setup();
  const file = join(output.path, candidate);
  const padding = " ".repeat(512 * 1024 - Buffer.byteLength(valid) - 7);
  await writeFile(file, `<!--${padding}-->${valid}`);
  expect((await output.read()).summary).toMatchObject({
    status: "passed",
    passed: 1,
  });
  for (const name of ["x" + candidate, candidate + ".old"]) {
    await rename(file, join(output.path, name));
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await rename(join(output.path, name), file);
  }
});

test("同名の通常ディレクトリーへの置換を拒否し、置換後の内容を削除しない", async () => {
  const output = setup();
  const moved = output.path + "-moved";
  const report = join(output.path, candidate);
  await rename(output.path, moved);
  try {
    await mkdir(output.path);
    await writeFile(report, valid);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await expect(output.close()).rejects.toThrow(
      "一時出力先を片付けられませんでした",
    );
    await expect(access(report)).resolves.toBeUndefined();
  } finally {
    await rm(output.path, { recursive: true, force: true });
    await rename(moved, output.path);
  }
});

test.each([
  "途中で短くなる",
  "読み取り直後に内容が変わる",
  "他の XML が追加される",
])("出力が %s 場合は途中の結果を取り込まない", async (change) => {
  const output = setup();
  const file = join(output.path, candidate);
  await writeFile(file, valid);
  const read = files.readExactBytes;
  const interception = vi
    .spyOn(files, "readExactBytes")
    .mockImplementationOnce(async (descriptor, size, onEarlyEnd) => {
      if (change === "途中で短くなる") await truncate(file, size - 1);
      const bytes = await read(descriptor, size, onEarlyEnd);
      if (change === "読み取り直後に内容が変わる")
        await writeFile(file, valid + "\n");
      if (change === "他の XML が追加される")
        await writeFile(join(output.path, "TESTS-Other.xml"), valid);
      return bytes;
    });
  try {
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
  } finally {
    interception.mockRestore();
  }
});

test("片付ける名前の移動直前に別ディレクトリーへ差し替わった場合は内容を消さない", async () => {
  const output = setup();
  const parent = dirname(output.path);
  const saved = join(parent, "original");
  const { rename: move } =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  let cleanup: string | undefined;
  vi.mocked(rename).mockImplementationOnce(async (source, target) => {
    await move(output.path, saved);
    await mkdir(output.path);
    await writeFile(join(output.path, "do-not-delete.txt"), "別のデータ");
    cleanup = join(parent, basename(String(target)));
    await move(source, target);
  });

  try {
    await expect(output.close()).rejects.toThrow(
      "一時出力先を片付けられませんでした",
    );
    expect(cleanup).toBeDefined();
    expect(await readFile(join(cleanup!, "do-not-delete.txt"), "utf8")).toBe(
      "別のデータ",
    );
  } finally {
    if (cleanup) await rm(cleanup, { recursive: true, force: true });
    await move(saved, output.path);
  }
});
