import { htmlDefaults } from "monaco-editor/languages/features/html/register.js";
import {
  javascriptDefaults,
  typescriptDefaults,
} from "monaco-editor/languages/features/typescript/register.js";
import { vi } from "vitest";
import type {
  ValidationRequest,
  ValidationResult,
} from "../ui/features/editor/validate.worker.ts";

// jsdom には Web Worker がない。診断はブラウザーと同じパーサーで生成する。
vi.mock("../ui/features/editor/validate.worker.ts?worker", async () => {
  const { checkDocument } = await import("../ui/features/editor/validate.ts");
  return {
    default: class {
      onmessage?: (event: MessageEvent<ValidationResult>) => void;
      postMessage({ version, path, text }: ValidationRequest) {
        queueMicrotask(() => {
          this.onmessage?.(
            new MessageEvent("message", {
              data: { version, issues: checkDocument(path, text) },
            }),
          );
        });
      }
      terminate() {
        delete this.onmessage;
      }
    },
  };
});

// Worker の診断と復旧は typescriptDiagnostics.test.ts と実ブラウザーで検査する。
vi.mock(
  "monaco-editor/languages/features/typescript/register.js",
  async (load) => {
    const getWorker = async () => async () => ({
      getSyntacticDiagnostics: async () => [],
      getSemanticDiagnostics: async () => [],
      getSuggestionDiagnostics: async () => [],
    });
    return {
      ...(await load<
        typeof import("monaco-editor/languages/features/typescript/register.js")
      >()),
      getJavaScriptWorker: getWorker,
      getTypeScriptWorker: getWorker,
    };
  },
);

export function stubMonacoEnvironment() {
  // jsdom には Web Worker がない。Monaco の補完やアウトラインは編集後に非同期で起動する。
  for (const defaults of [htmlDefaults, javascriptDefaults, typescriptDefaults])
    defaults.setModeConfiguration({});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom has no canvas renderer. Monaco draws its overview ruler separately
  // from the text model and the commands used in these tests.
  const canvas = {
    clearRect() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => canvas) as unknown as typeof HTMLCanvasElement.prototype.getContext,
  );
}
