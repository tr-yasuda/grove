import oniguruma from "vscode-oniguruma";
import wasm from "vscode-oniguruma/release/onig.wasm?url&inline";
import {
  analyzeTextMate,
  TextMateLineTimeout,
  TextMateSourceLimit,
  textMateBindings,
} from "./grammar.ts";
import type { TextMateRequest, TextMateResult } from "./protocol.ts";

self.onmessage = ({ data }: MessageEvent<TextMateRequest>) => {
  void run(data).then(
    (result) => self.postMessage(result),
    (error: unknown) => {
      const reason =
        error instanceof TextMateSourceLimit
          ? "limit"
          : error instanceof TextMateLineTimeout
            ? "timeout"
            : "grammar";
      self.postMessage({
        kind: "unavailable",
        reason,
      } satisfies TextMateResult);
    },
  );
};

async function run(request: TextMateRequest): Promise<TextMateResult> {
  // Decode the bundled asset in this worker. The renderer's CSP forbids fetch.
  const bytes = Uint8Array.from(atob(wasm.split(",", 2)[1]), (byte) =>
    byte.charCodeAt(0),
  );
  await oniguruma.loadWASM(bytes);
  if (request.kind === "inspect") {
    const bindings = textMateBindings(request.bundle, oniguruma);
    return { kind: "bindings", bindings };
  }
  const spans = await analyzeTextMate(
    request.bundle,
    request.scope,
    request.source,
    oniguruma,
  );
  return { kind: "spans", spans };
}
