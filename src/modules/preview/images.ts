import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { checked } from "../../git.ts";

function imageType(path: string, bytes: Buffer) {
  // Restrict the MIME independently of file names. The browser validates the body.
  const ascii = (start: number, length: number) =>
    bytes.toString("latin1", start, start + length);
  switch (extname(path).toLowerCase()) {
    case ".png":
      if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
      break;
    case ".jpg":
    case ".jpeg":
      if (ascii(0, 3) === "\xff\xd8\xff") return "image/jpeg";
      break;
    case ".gif":
      if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
      break;
    case ".webp":
      if (
        ascii(0, 4) === "RIFF" &&
        ascii(8, 4) === "WEBP" &&
        ["VP8 ", "VP8L", "VP8X"].includes(ascii(12, 4))
      )
        return "image/webp";
      break;
    case ".ico":
      if (
        bytes.length >= 22 &&
        bytes.readUInt32LE(0) === 0x10000 &&
        bytes.readUInt16LE(4) > 0
      )
        return "image/x-icon";
      break;
  }
  throw new Error("未対応の画像形式か、拡張子とファイルの内容が一致しません。");
}

export async function image(cwd: string, path: string): Promise<string> {
  const { file, stat } = await checked(cwd, path);
  const fd = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await fd.stat();
    if (
      !current.isFile() ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.nlink !== 1 ||
      current.size !== stat.size
    )
      throw new Error("画像ファイルが変更されました。開き直してください。");
    // checked() enforces 8 MiB. Never follow a growing file past that bound.
    const bytes = Buffer.alloc(current.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead)
        throw new Error("画像の読み込み中にファイルが変更されました。");
      offset += bytesRead;
    }
    return `data:${imageType(path, bytes)};base64,${bytes.toString("base64")}`;
  } finally {
    await fd.close();
  }
}
