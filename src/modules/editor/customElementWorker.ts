import { parentPort } from "node:worker_threads";
import { customElementTagAt } from "./customElementTag.ts";
import { customElementRegistrationOffsets } from "./customElementRegistrations.ts";

export type CustomElementParserRequest =
  | { kind: "tag"; source: string; cursor: number }
  | { kind: "script"; path: string; source: string; tag: string };

export type CustomElementParserReplies = {
  tag: string | undefined;
  script: number[] | undefined;
};

const parser = parentPort;
if (!parser) throw Error("カスタム要素は Worker で解析してください。");
parser.on("message", (request: CustomElementParserRequest) => {
  if (request.kind === "tag") {
    parser.postMessage(customElementTagAt(request.source, request.cursor));
    return;
  }
  let offsets: number[] | undefined;
  try {
    offsets = customElementRegistrationOffsets(
      request.path,
      request.source,
      request.tag,
    );
  } catch {
    // 深くネストしたソースを構文解析できない場合も、残りのファイルは検索できる。
    offsets = undefined;
  }
  parser.postMessage(offsets);
});
