import {
  create,
  initialize,
} from "monaco-editor/language/typescript/ts.worker.js";
import { jsxStructure } from "./jsxStructure.ts";

self.onmessage = () => {
  initialize((context, options) => {
    const worker = create(context, options);
    return Object.assign(worker, {
      async getJsxStructure(path: string) {
        const text = await worker.getScriptText(path);
        if (text === undefined) return [];
        return jsxStructure(path, text);
      },
    });
  });
};
