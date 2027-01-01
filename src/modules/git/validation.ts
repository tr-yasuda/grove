import { isAbsolute, sep } from "node:path";

const MAX_EDITOR_MIB = 8;
export const MAX_EDITOR_BYTES = MAX_EDITOR_MIB * 1024 * 1024;
export class EditorFileTooLargeError extends Error {
  constructor() {
    super(`${MAX_EDITOR_MIB} MiB を超えるファイルはエディターで開けません。`);
  }
}

export function assertEditorSize(size: number) {
  if (size > MAX_EDITOR_BYTES) throw new EditorFileTooLargeError();
}

// Preserve the BOM and reject malformed input rather than corrupting it on save.
export function utf8(data: Buffer) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    data,
  );
}
export function text(data: Buffer) {
  assertEditorSize(data.length);
  if (data.includes(0)) throw new Error("バイナリファイルは表示できません。");
  return utf8(data);
}

export function revision(id: string) {
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id))
    throw new Error("Git オブジェクト ID は省略せずに指定してください。");
  return id;
}
export function validatePath(path: string) {
  if (
    isAbsolute(path) ||
    path.includes("\0") ||
    path
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || /^\.git$/i.test(part),
      ) ||
    (sep === "\\" && (/[\\:]/.test(path) || /[ .](\/|$)/.test(path)))
  ) {
    throw new Error("作業ツリー内の相対パスを指定してください。");
  }
}
