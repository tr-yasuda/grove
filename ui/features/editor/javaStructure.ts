import type { editor } from "monaco-editor/editor/editor.api.js";
import type {
  DocumentSymbol,
  Position,
} from "../../../src/modules/lsp/contracts.ts";
import type { JavaDeclaration } from "../../../src/modules/java/javaStructureParser.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  StructureReadError,
  type DocumentSymbolReader,
} from "./useStructureTree.ts";

function toDocumentSymbols(
  declarations: JavaDeclaration[],
  positionAt: (offset: number) => Position,
): DocumentSymbol[] {
  return declarations.map(({ name, kind, start, end, children }) => ({
    name,
    kind,
    range: { start: positionAt(start), end: positionAt(end) },
    children: toDocumentSymbols(children, positionAt),
  }));
}

const JAVA_STRUCTURE_MAX_CODE_UNITS = 512 * 1024;
const largeSource = () =>
  new StructureReadError(
    tr(
      "512 KiB を超える Java ファイルは解析できません。",
      "Java files larger than 512 KiB cannot be parsed.",
    ),
  );

export function javaStructureReader(fileName: string) {
  let viewId = crypto.randomUUID();
  let pending = 0;
  let cached:
    | {
        model: editor.ITextModel;
        version: number;
        ready: boolean;
        result: ReturnType<typeof call<"javaFileStructure">>;
      }
    | undefined;

  const read: DocumentSymbolReader = async (model, signal) => {
    if (model.getValueLength() > JAVA_STRUCTURE_MAX_CODE_UNITS)
      throw largeSource();
    const version = model.getVersionId();
    if (cached?.model !== model || cached.version !== version) {
      const result = call(
        "javaFileStructure",
        viewId,
        model.getValue(),
        fileName,
      );
      const snapshot = { model, version, result, ready: false };
      cached = snapshot;
      function discard() {
        if (cached === snapshot) cached = undefined;
      }
      pending++;
      void result.then(
        ({ kind }) => {
          pending--;
          snapshot.ready = kind === "declarations" || kind === "syntax";
          if (!snapshot.ready) discard();
        },
        () => {
          pending--;
          discard();
        },
      );
    }
    const reply = await cached.result;
    signal.throwIfAborted();
    switch (reply.kind) {
      case "jdk":
        throw new StructureReadError(
          tr(
            "JDK 17 以降の java を Grove の起動環境の PATH に追加してください。",
            "Add java from JDK 17 or later to the PATH used to start Grove.",
          ),
        );
      case "syntax":
        throw new StructureReadError(
          tr("Java の構文を確認してください。", "Check the Java syntax."),
        );
      case "limit":
        throw largeSource();
      case "cancelled":
        throw Error("Java structure request cancelled");
      case "declarations":
        return toDocumentSymbols(reply.declarations, (offset) => {
          const { lineNumber, column } = model.getPositionAt(offset);
          return { line: lineNumber - 1, character: column - 1 };
        });
    }
  };
  return {
    read,
    cancel() {
      if (!pending) return;
      if (!cached?.ready) cached = undefined;
      void call("cancelJavaFileStructure", viewId).catch(() => {});
      viewId = crypto.randomUUID();
    },
  };
}
