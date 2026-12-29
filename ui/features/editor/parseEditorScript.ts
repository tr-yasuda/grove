import { parse, type ParserOptions, type ParserPlugin } from "@babel/parser";

export const MAX_EDITOR_SCRIPT_SOURCE_CODE_UNITS = 131_072;

type EditorScriptOptions = Pick<
  ParserOptions,
  "attachComment" | "createParenthesizedExpressions" | "tokens"
>;

export function parseEditorScript(
  source: string,
  path: string,
  options: EditorScriptOptions,
) {
  const plugins: ParserPlugin[] = ["decoratorAutoAccessors"];
  if (/\.(?:[cm]?ts|tsx)$/i.test(path))
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/i.test(path) }]);
  if (!/\.[cm]?ts$/i.test(path)) plugins.push("jsx");

  const parserOptions: ParserOptions = {
    // TypeScript in .cts files can declare imports and exports, while top-level await remains invalid.
    allowImportExportEverywhere: /\.cts$/i.test(path),
    sourceType: /\.c[jt]s$/i.test(path)
      ? "commonjs"
      : /\.m[jt]s$/i.test(path)
        ? "module"
        : "unambiguous",
  };

  // Legacy TypeScript parameter decorators and decorators after export require different parser modes.
  for (const decorators of ["decorators-legacy", "decorators"] as const) {
    const configured = { ...parserOptions, plugins: [...plugins, decorators] };
    try {
      return {
        parsed: parse(source, { ...configured, ...options }),
        options: configured,
      };
    } catch {
      continue;
    }
  }
}
