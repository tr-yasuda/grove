import assert from "node:assert/strict";
import { test, vi, type TestContext } from "vitest";
import {
  mkdir,
  open,
  utimes,
  type FileHandle,
  mkdtemp,
  realpath,
  rm,
  symlink,
  link,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { image } from "../src/modules/preview/images.ts";

async function fixture(context: TestContext) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "grove-image-")));
  context.onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "assets"));
  return cwd;
}
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
test("PNGのバイト列を保持し、既知のファイルシグネチャに対応するMIMEタイプを返す", async (context) => {
  const cwd = await fixture(context);
  const headers: [string, string, Buffer][] = [
    ["png", "png", png],
    ["JPG", "jpeg", Buffer.from("ffd8ffe0", "hex")],
    ["jpeg", "jpeg", Buffer.from("ffd8ffe0", "hex")],
    ["gif", "gif", Buffer.from("GIF87a")],
    ["gif", "gif", Buffer.from("GIF89a")],
    ["webp", "webp", Buffer.from("RIFF....WEBPVP8 ")],
    ["webp", "webp", Buffer.from("RIFF....WEBPVP8L")],
    ["webp", "webp", Buffer.from("RIFF....WEBPVP8X")],
    [
      "ico",
      "x-icon",
      Buffer.concat([Buffer.from("000001000100", "hex"), Buffer.alloc(16)]),
    ],
  ];
  for (const [extension, type, data] of headers) {
    const path = `assets/写真.${extension}`;
    await writeFile(join(cwd, path), data);
    assert.equal(
      await image(cwd, path),
      `data:image/${type};base64,${data.toString("base64")}`,
    );
  }
});

test("PNG・WebP・ICO の拡張子でも実際の内容が別形式なら画像として返さない", async (context) => {
  const cwd = await fixture(context);
  for (const [path, contents] of [
    ["different.png", Buffer.from("GIF89a")],
    ["different.webp", Buffer.from("RIFF....WAVEfmt ")],
    ["different.ico", png],
  ] as const) {
    await writeFile(join(cwd, path), contents);
    await assert.rejects(
      image(cwd, path),
      /拡張子とファイルの内容が一致しません/,
    );
  }
});
test("危険なパス、サイズ超過、SVG、形式の不一致がある画像を拒否する", async (context) => {
  const cwd = await fixture(context);
  const file = join(cwd, "photo.png");
  await writeFile(file, png);
  await mkdir(join(cwd, ".git"));
  await writeFile(join(cwd, ".git", "photo.png"), png);
  await writeFile(join(cwd, "photo.gif"), png);
  await writeFile(join(cwd, "photo.svg"), "<svg/>");
  await writeFile(join(cwd, "fake.jpg"), "<svg/>");
  for (const name of [
    file,
    "assets/../photo.png",
    ".git/photo.png",
    "photo.gif",
    "photo.svg",
    "fake.jpg",
  ])
    await assert.rejects(image(cwd, name));
  await truncate(file, 8 * 1024 * 1024 + 1);
  await assert.rejects(image(cwd, "photo.png"), /8 MiB/);
});
test(
  "画像ファイルまたは親ディレクトリがシンボリックリンクなら読み込みを拒否する",
  {
    skip: process.platform === "win32",
  },
  async (context) => {
    const cwd = await fixture(context);
    const path = join(cwd, "assets", "photo.png");
    await writeFile(path, png);
    await symlink("assets/photo.png", join(cwd, "photo.png"));
    await symlink("assets", join(cwd, "alias"));
    await assert.rejects(image(cwd, "photo.png"));
    await assert.rejects(image(cwd, "alias/photo.png"));
    await link(path, join(cwd, "copy.png"));
    await assert.rejects(image(cwd, "copy.png"));
  },
);

test.for(["同じサイズで上書き", "読み込み途中で短縮"] as const)(
  "画像を%sすると結果を破棄し、新しい画像を開き直せる",
  async (change, context) => {
    const cwd = await fixture(context);
    const path = join(cwd, "photo.gif");
    await writeFile(path, "GIF89a111111");
    await utimes(path, 1, 1);
    const handle = await open(path, "r");
    const prototype: FileHandle = Object.getPrototypeOf(handle);
    await handle.close();
    const originalRead = prototype.read;
    const spy = vi
      .spyOn(prototype, "read")
      .mockImplementationOnce(async function (
        this: FileHandle,
        buffer: unknown,
      ) {
        assert(Buffer.isBuffer(buffer));
        const result = await originalRead.call(this, {
          buffer,
          offset: 0,
          length: 8,
          position: 0,
        });
        if (change === "同じサイズで上書き")
          await writeFile(path, "GIF89a222222");
        else await truncate(path, 8);
        return result;
      });
    context.onTestFinished(() => spy.mockRestore());
    await assert.rejects(image(cwd, "photo.gif"), /画像.*変更/);
    await writeFile(path, "GIF89a222222");
    assert.equal(
      await image(cwd, "photo.gif"),
      "data:image/gif;base64," + Buffer.from("GIF89a222222").toString("base64"),
    );
  },
);
