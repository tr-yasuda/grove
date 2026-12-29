import { Dir } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as git from "../git/cli.ts";
import * as worktreeFiles from "../git/files.ts";
import { helmBaseInputs, helmWorktreeInputs } from "./inputs.ts";

const request = {
  chart: "deploy/Chart.yaml",
  namespace: "preview",
  release: "review",
  values: [],
};
const reference = "a".repeat(40);
const chart = "apiVersion: v2\nname: sample\nversion: 0.1.0\n";

afterEach(() => vi.restoreAllMocks());

function gitTreeLine(mode: string, name: string, size: number) {
  return Buffer.from(`${mode} blob ${reference} ${size}\t${name}\0`);
}

it.each([
  {
    name: "一覧が途中で途切れた",
    listing: { stdout: Buffer.alloc(0), truncated: true },
    kind: "limited",
  },
  {
    name: "一覧に解析できないレコードがある",
    listing: { stdout: Buffer.from("incomplete-record\0"), truncated: false },
    kind: "unsafeInput",
  },
  {
    name: "Git にリンクのまま登録されたテンプレートがある",
    listing: {
      stdout: gitTreeLine("120000", "deploy/templates/settings.yaml", 23),
      truncated: false,
    },
    kind: "unsafeInput",
  },
  {
    name: "無視設定のファイルが入力上限を超える",
    listing: {
      stdout: gitTreeLine("100644", "deploy/.helmignore", 33 * 1024 * 1024),
      truncated: false,
    },
    kind: "limited",
  },
])("$name 場合は基準版の採取を中断する", async ({ listing, kind }) => {
  const readLocal = vi
    .spyOn(git, "gitReadLocalPreview")
    .mockResolvedValueOnce(listing);
  await expect(
    helmBaseInputs(
      "/fixture",
      reference,
      request,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ kind, side: "base" });
  expect(readLocal).toHaveBeenCalledTimes(1);
});

it("Git のオブジェクトから期待した長さを読めない場合は採取を中断する", async () => {
  vi.spyOn(git, "gitReadLocalPreview")
    .mockResolvedValueOnce({
      stdout: gitTreeLine("100644", request.chart, 40),
      truncated: false,
    })
    .mockResolvedValueOnce({ stdout: Buffer.from(".short"), truncated: false });
  await expect(
    helmBaseInputs(
      "/fixture",
      reference,
      request,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ kind: "inputsChanged", side: "base" });
});

async function withChart(runCase: (worktree: string) => Promise<void>) {
  const worktree = await mkdtemp(join(tmpdir(), "grove-helm-inputs-test-"));
  try {
    await mkdir(join(worktree, "deploy"));
    await writeFile(join(worktree, request.chart), chart);
    await writeFile(join(worktree, "settings.yaml"), "value: first\n");
    await runCase(worktree);
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
}

it.each(["書き換え", "削除", "リンクへ置換"] as const)(
  "値ファイルが読み取り直後に%sされた場合に比較用のコピーを返さない",
  async (change) => {
    await withChart(async (worktree) => {
      const target = join(worktree, "settings.yaml");
      const read = worktreeFiles.readCheckedBytes;
      vi.spyOn(worktreeFiles, "readCheckedBytes").mockImplementation(
        async (file) => {
          const captured = await read(file);
          if (!file.file.endsWith("/settings.yaml")) return captured;
          if (change === "書き換え")
            await writeFile(target, "value: second-longer\n");
          else await rm(target);
          if (change === "リンクへ置換") await symlink(request.chart, target);
          return captured;
        },
      );
      await expect(
        helmWorktreeInputs(
          worktree,
          { ...request, values: ["settings.yaml"] },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ kind: "inputsChanged", side: "workspace" });
    });
  },
);

it("ディレクトリーがなくなった場合とハードリンクの入力を区別する", async () => {
  await withChart(async (worktree) => {
    await expect(
      helmWorktreeInputs(
        worktree,
        { ...request, chart: "missing/Chart.yaml" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ kind: "chartMissing", side: "workspace" });
    await link(
      join(worktree, "settings.yaml"),
      join(worktree, "deploy", "copy.yaml"),
    );
    await expect(
      helmWorktreeInputs(worktree, request, new AbortController().signal),
    ).rejects.toMatchObject({ kind: "unsafeInput", side: "workspace" });
  });
});

it("巨大なディレクトリーは上限を越えた直後に列挙を止め FD を閉じる", async () => {
  await withChart(async (worktree) => {
    const folder = join(worktree, "deploy");
    for (let index = 0; index < 1100; index++)
      await mkdir(join(folder, `empty-${index}`));
    const iterate = Dir.prototype[Symbol.asyncIterator];
    let entries = 0;
    const opened: Dir[] = [];
    vi.spyOn(Dir.prototype, Symbol.asyncIterator).mockImplementation(
      async function* (this: Dir) {
        opened.push(this);
        for await (const entry of iterate.call(this)) {
          entries++;
          yield entry;
        }
        return undefined;
      },
    );
    await expect(
      helmWorktreeInputs(worktree, request, new AbortController().signal),
    ).rejects.toMatchObject({ kind: "limited" });
    expect(entries).toBe(1025);
    expect(opened).toHaveLength(1);
    await expect(opened[0].read()).rejects.toMatchObject({
      code: "ERR_DIR_CLOSED",
    });
  });
});

it("開いた後の版不一致を再試行できる外部変更として返す", async () => {
  await withChart(async (worktree) => {
    const read = worktreeFiles.readCheckedBytes;
    vi.spyOn(worktreeFiles, "readCheckedBytes").mockImplementationOnce(
      async (observed) => {
        await writeFile(
          join(worktree, request.chart),
          `${chart}description: externally appended\n`,
        );
        return read(observed);
      },
    );
    await expect(
      helmWorktreeInputs(worktree, request, new AbortController().signal),
    ).rejects.toMatchObject({ kind: "inputsChanged", side: "workspace" });
  });
});

it("外部編集の前のチャートと編集後の値ファイルを混ぜて返さない", async () => {
  await withChart(async (worktree) => {
    const read = worktreeFiles.readCheckedBytes;
    const updatedValues = "value: second-generation\n";
    let readUpdatedValues = false;
    vi.spyOn(worktreeFiles, "readCheckedBytes").mockImplementation(
      async (observed) => {
        const bytes = await read(observed);
        if (observed.file.endsWith("/Chart.yaml")) {
          await writeFile(
            join(worktree, request.chart),
            `${chart}description: second generation\n`,
          );
          await writeFile(join(worktree, "settings.yaml"), updatedValues);
        }
        if (observed.file.endsWith("/settings.yaml"))
          readUpdatedValues = bytes.toString("utf8") === updatedValues;
        return bytes;
      },
    );
    await expect(
      helmWorktreeInputs(
        worktree,
        { ...request, values: ["settings.yaml"] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ kind: "inputsChanged", side: "workspace" });
    expect(readUpdatedValues).toBe(true);
  });
});
