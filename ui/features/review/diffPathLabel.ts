export function displayDiffPath(path: string) {
  // Native option labels collapse consecutive spaces and control characters.
  // Keep the original path as the selected value and display its escapes.
  return JSON.stringify(path)
    .slice(1, -1)
    .replace(/[\p{White_Space}\p{Cc}\p{Cf}]/gu, (character) => {
      const codePoint = character.codePointAt(0)!;
      const hex = codePoint.toString(16);
      return codePoint <= 0xffff
        ? "\\u" + hex.padStart(4, "0")
        : "\\u{" + hex + "}";
    });
}
