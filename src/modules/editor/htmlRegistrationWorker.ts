import { parentPort } from "node:worker_threads";
import { angularJsControllerAt } from "./angularJsControllerAttribute.ts";
import { angularJsControllerOffsets } from "./angularJsControllerRegistrations.ts";
import { customElementTagAt } from "./customElementTag.ts";
import { customElementRegistrationOffsets } from "./customElementRegistrations.ts";
import type { HtmlRegistrationKind } from "./htmlRegistrationContract.ts";

export type HtmlRegistrationParserRequest = {
  registration: HtmlRegistrationKind;
} & (
  | { kind: "reference"; source: string; cursor: number }
  | { kind: "script"; path: string; source: string; name: string }
);

export type HtmlRegistrationParserReplies = {
  reference: string | undefined;
  script: number[] | undefined;
};

const parser = parentPort;
if (!parser) throw Error("HTML の登録先は Worker で解析してください。");
parser.on("message", (request: HtmlRegistrationParserRequest) => {
  if (request.kind === "reference") {
    const locate =
      request.registration === "customElement"
        ? customElementTagAt
        : angularJsControllerAt;
    parser.postMessage(locate(request.source, request.cursor));
    return;
  }
  let offsets: number[] | undefined;
  try {
    const registrations =
      request.registration === "customElement"
        ? customElementRegistrationOffsets
        : angularJsControllerOffsets;
    offsets = registrations(request.path, request.source, request.name);
  } catch {
    // 深くネストしたソースを構文解析できない場合も、残りのファイルは検索できる。
    offsets = undefined;
  }
  parser.postMessage(offsets);
});
