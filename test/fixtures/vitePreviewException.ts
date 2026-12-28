import type { EventEmitter } from "node:events";

export function vitePreviewException(
  url: string,
  original = "const value: number = 1;\nthrow Error();\n",
) {
  const data = {
    version: 3,
    sources: ["main.ts"],
    sourcesContent: [original],
    names: [],
    mappings: "AACA",
  };
  const sourceMapURL = `data:application/json;base64,${Buffer.from(JSON.stringify(data)).toString("base64")}`;
  const scriptSource = `throw Error();\n//# sourceMappingURL=${sourceMapURL}`;
  const script = {
    scriptId: "2",
    url,
    embedderName: url,
    startLine: 0,
    startColumn: 0,
    executionContextId: 1,
    length: scriptSource.length,
    sourceMapURL,
  };
  const exception = {
    exceptionDetails: {
      scriptId: "2",
      executionContextId: 1,
      lineNumber: 0,
      columnNumber: 6,
    },
  };
  function register(
    events: EventEmitter,
    fields: Record<string, unknown> = {},
  ) {
    events.emit("message", {}, "Runtime.executionContextCreated", {
      context: { id: 1, auxData: { isDefault: true } },
    });
    events.emit("message", {}, "Debugger.scriptParsed", {
      ...script,
      ...fields,
    });
  }
  return { original, scriptSource, script, exception, register };
}
