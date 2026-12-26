import { createWriteStream } from "node:fs";
import { createRequire } from "node:module";
import { finished } from "node:stream/promises";
import {
  PRETTIER_RESULT_MAX_BYTES,
  type PrettierRequest,
  type PrettierResult,
} from "./prettierProcess.ts";

type Prettier = {
  version: string;
  getFileInfo(
    path: string,
    options: Record<string, unknown>,
  ): Promise<{ ignored: boolean; inferredParser: string | null }>;
  resolveConfigFile(path: string): Promise<string | null>;
  resolveConfig(
    path: string,
    options: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  format(
    source: string,
    options: Record<string, unknown>,
  ): string | Promise<string>;
};

async function format(request: PrettierRequest): Promise<PrettierResult> {
  const {
    entry,
    version,
    filename,
    configPaths,
    ignorePaths,
    source,
    editorConfig,
    endOfLine,
  } = request;
  const require = createRequire(entry);
  if (require.resolve("prettier") !== entry) return { kind: "configuration" };
  const prettier: Prettier = require("prettier");
  if (prettier.version !== version) return { kind: "configuration" };
  const fileInfo = await prettier.getFileInfo(filename, {
    resolveConfig: false,
  });
  if (fileInfo.ignored) return { kind: "ignored" };
  for (const ignorePath of ignorePaths) {
    if (
      (
        await prettier.getFileInfo(filename, {
          ignorePath,
          resolveConfig: false,
        })
      ).ignored
    )
      return { kind: "ignored" };
  }
  const config = configPaths.length
    ? await prettier.resolveConfigFile(filename)
    : null;
  if (config && !configPaths.includes(config)) return { kind: "configuration" };
  const settings = config
    ? await prettier.resolveConfig(filename, { config })
    : null;
  if (!fileInfo.inferredParser && !settings?.parser) {
    const plugins = settings?.plugins;
    if (
      !plugins ||
      !(await prettier.getFileInfo(filename, { plugins, resolveConfig: false }))
        .inferredParser
    )
      return { kind: "unsupported" };
  }
  const editorOptions = editorConfig
    ? await prettier.resolveConfig(editorConfig.filename, {
        config: editorConfig.emptyConfig,
        editorconfig: true,
      })
    : null;
  const body = source.replace(/^\uFEFF/, "");
  const result = await prettier.format(body, {
    ...editorOptions,
    ...settings,
    filepath: filename,
    endOfLine,
  });
  const text = source.startsWith("\uFEFF") ? `\uFEFF${result}` : result;
  if (Buffer.byteLength(text, "utf8") > PRETTIER_RESULT_MAX_BYTES)
    return { kind: "outputLimit" };
  return { kind: "formatted", text, config: config ?? undefined };
}

process.stdin.setEncoding("utf8");
let input = "";
for await (const chunk of process.stdin) input += chunk;
const result = await format(JSON.parse(input)).catch((): PrettierResult => ({
  kind: "configuration",
}));
// Configuration and plugins can write to stdout. Only FD 3 carries the result.
const output = createWriteStream("", { fd: 3 });
output.end(JSON.stringify(result));
await finished(output);
