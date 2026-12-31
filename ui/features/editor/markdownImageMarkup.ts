const uriScheme = /^[a-z][a-z\d+.-]*:/i;
const invalidInlineTextCharacter = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

function worktreePathParts(path: string): string[] {
  const parts = path.split("/");
  if (
    /^[a-z]:\//i.test(path) ||
    /[\\\p{Cc}\p{Cs}]/u.test(path) ||
    parts.some(
      (part) => !part || part === "." || part === ".." || /^\.git$/i.test(part),
    )
  ) {
    throw new Error("path");
  }
  return parts;
}

function encodeEntities(text: string, characters: RegExp): string {
  return text.replace(
    characters,
    (character) => `&#${character.charCodeAt(0)};`,
  );
}

export function markdownImageMarkup(
  documentPath: string,
  imagePath: string,
  alt: string,
  title: string,
): string {
  const documentDirectory = worktreePathParts(documentPath).slice(0, -1);
  const imageParts = worktreePathParts(imagePath);
  if (!/\.(?:png|jpe?g|gif|webp|ico)$/i.test(imagePath))
    throw new Error("path");
  if (invalidInlineTextCharacter.test(alt)) throw new Error("alt");
  if (invalidInlineTextCharacter.test(title)) throw new Error("title");

  let sharedDirectories = 0;
  while (
    sharedDirectories < documentDirectory.length &&
    sharedDirectories < imageParts.length - 1 &&
    documentDirectory[sharedDirectories] === imageParts[sharedDirectories]
  ) {
    sharedDirectories++;
  }
  const parentDirectories = "../".repeat(
    documentDirectory.length - sharedDirectories,
  );
  const relativeImageParts = imageParts.slice(sharedDirectories);
  // リンクの解決時には最初の区切りまでを復号して URI スキームを判定する。
  const prefix =
    parentDirectories ||
    (uriScheme.test(relativeImageParts[0].trimStart()) ? "./" : "");
  const destination =
    prefix +
    relativeImageParts
      .map((part) =>
        encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29"),
      )
      .join("/");
  // GFM は画像の構文を読む前に縦棒で表のセルを分ける。
  const label = encodeEntities(alt, /[&\\[\]<>*_`~|$@.:]/g);
  const titleSuffix = title ? ` "${encodeEntities(title, /[&"<>\\|]/g)}"` : "";
  return `![${label}](${destination}${titleSuffix})`;
}
