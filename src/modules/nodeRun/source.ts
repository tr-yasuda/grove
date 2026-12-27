export const inspectorLineSeparators = /[\u2028\u2029]/;

export function isNodeScriptPath(path: string) {
  return /\.[cm]?js$/i.test(path);
}
