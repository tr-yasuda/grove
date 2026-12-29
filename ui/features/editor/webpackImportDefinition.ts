import type { editor, IPosition } from "monaco-editor/editor/editor.api.js";
import type { WebpackAliasResult } from "../../../src/modules/webpack/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { textVersion } from "./textVersion.ts";

type Found = Extract<WebpackAliasResult, { status: "found" }>;
type Lookup = Found | { status: "error"; message: string };

const MAX_SOURCE_CODE_UNITS = 1024 * 1024;

const messages = {
  configuration: tr(
    "Webpack の別名を読み取れませんでした。設定を確認してください。",
    "Could not read the Webpack alias. Check the configuration.",
  ),
  ambiguous: tr(
    "同じフォルダーに Webpack の設定が複数あります。",
    "Multiple Webpack configuration files are in the same folder.",
  ),
  unresolved: tr(
    "Webpack の別名から移動できるファイルが見つかりませんでした。",
    "No file was found for the Webpack alias.",
  ),
  scope: tr(
    "移動先と設定には作業ツリー内の通常ファイルを使ってください。",
    "Use regular files in the worktree for the destination and configuration.",
  ),
  changed: tr(
    "ファイルが変わりました。開き直してから検索してください。",
    "The file changed. Reopen it and search again.",
  ),
  limit: tr(
    "Webpack の別名検索が読み込み上限を超えました。",
    "The Webpack alias lookup exceeded its read limit.",
  ),
  timeout: tr(
    "Webpack の別名検索が時間切れになりました。",
    "The Webpack alias lookup timed out.",
  ),
  unreadable: tr(
    "Webpack の別名の移動先を読み込めませんでした。",
    "Could not read the Webpack alias destination.",
  ),
};

export function mightSelectModule(
  model: editor.ITextModel,
  { lineNumber }: IPosition,
) {
  const line = model.getLineContent(lineNumber);
  return (
    /["'`]/.test(line) ||
    line.endsWith("\\") ||
    (lineNumber > 1 && model.getLineContent(lineNumber - 1).endsWith("\\"))
  );
}

export function cancelWebpackLookupOnAbort(
  session: string,
  requestId: string,
  signal: AbortSignal,
) {
  function cancel() {
    void call("cancelWebpackImport", session, requestId).catch(() => {});
  }
  signal.addEventListener("abort", cancel, { once: true });
  return () => signal.removeEventListener("abort", cancel);
}

export async function webpackImportDefinition(
  session: string,
  path: string,
  model: editor.ITextModel,
  position: IPosition,
  savedText: string,
  signal: AbortSignal,
): Promise<Lookup | undefined> {
  if (model.getValueLength() > MAX_SOURCE_CODE_UNITS) return;
  const sourceVersion = await textVersion(savedText);
  if (signal.aborted) return;
  const requestId = crypto.randomUUID();
  const stop = cancelWebpackLookupOnAbort(session, requestId, signal);
  const result = await call(
    "webpackImport",
    session,
    path,
    {
      source: model.getValue(),
      offset: model.getOffsetAt(position),
      sourceVersion,
    },
    requestId,
  ).finally(stop);
  switch (result.status) {
    case "selection":
    case "unconfigured":
    case "unmatched":
      return undefined;
    case "found":
      return result;
    default:
      return { status: "error", message: messages[result.status] };
  }
}
