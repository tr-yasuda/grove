import { embeddedPng, NOTEBOOK_IMAGE_BUDGET } from "./notebookPng.ts";

export const MAX_NOTEBOOK_CHARS = 2_000_000;
const MAX_CELLS = 200;
const MAX_OUTPUTS = 200;
const MAX_TEXT_CHARS = 12_000;

export type NotebookText = { text: string; truncated: boolean };
export type NotebookOutput =
  | { kind: "stdout" | "stderr" | "error" | "text"; text: NotebookText }
  | { kind: "png"; source: string; fallback?: NotebookText }
  | { kind: "image-unavailable" | "unsupported" };
type Cell = {
  kind: "markdown" | "raw" | "code" | "unsupported";
  source: NotebookText | undefined;
  outputs: NotebookOutput[];
  outputsOmitted: boolean;
};
export type Notebook =
  | { status: "invalid" | "unsupported" | "too-large" }
  | { status: "ready"; cells: Cell[]; cellsOmitted: boolean };

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function lines(value: unknown) {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return value.join("");
}

function excerpt(value: string): NotebookText {
  if (value.length <= MAX_TEXT_CHARS) return { text: value, truncated: false };
  const boundaryCodePoint = value.codePointAt(MAX_TEXT_CHARS - 1) ?? 0;
  const end = boundaryCodePoint > 0xffff ? MAX_TEXT_CHARS - 1 : MAX_TEXT_CHARS;
  return { text: value.slice(0, end), truncated: true };
}

export function parseNotebook(source: string): Notebook {
  if (source.length > MAX_NOTEBOOK_CHARS) return { status: "too-large" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { status: "invalid" };
  }
  const notebook = record(parsed);
  if (!notebook || !Number.isInteger(notebook.nbformat))
    return { status: "invalid" };
  if (notebook.nbformat !== 4) return { status: "unsupported" };
  if (!Array.isArray(notebook.cells)) return { status: "invalid" };

  let remainingOutputs = MAX_OUTPUTS;
  const imageBudget = { ...NOTEBOOK_IMAGE_BUDGET };
  function readOutput(value: unknown): NotebookOutput {
    const output = record(value);
    if (output?.output_type === "stream") {
      const text = lines(output.text);
      if (
        text !== undefined &&
        (output.name === "stdout" || output.name === "stderr")
      )
        return { kind: output.name, text: excerpt(text) };
    }
    if (output?.output_type === "error") {
      const traceback: unknown = output.traceback;
      if (
        Array.isArray(traceback) &&
        traceback.length &&
        traceback.every((row) => typeof row === "string")
      )
        return { kind: "error", text: excerpt(traceback.join("\n")) };
      if (typeof output.ename === "string" && typeof output.evalue === "string")
        return {
          kind: "error",
          text: excerpt(`${output.ename}: ${output.evalue}`),
        };
    }
    if (
      output?.output_type === "display_data" ||
      output?.output_type === "execute_result"
    ) {
      const formats = record(output.data);
      const png = lines(formats?.["image/png"]);
      const text = lines(formats?.["text/plain"]);
      if (png !== undefined) {
        const image = embeddedPng(png, imageBudget);
        if (image) {
          imageBudget.bytes -= image.bytes;
          imageBudget.pixels -= image.pixels;
          return {
            kind: "png",
            source: image.source,
            ...(text === undefined ? {} : { fallback: excerpt(text) }),
          };
        }
      }
      if (text !== undefined) return { kind: "text", text: excerpt(text) };
      if (png !== undefined) return { kind: "image-unavailable" };
    }
    return { kind: "unsupported" };
  }
  const cells = notebook.cells
    .slice(0, MAX_CELLS)
    .map((value: unknown): Cell => {
      const cell = record(value);
      const kind = cell?.cell_type;
      if (kind !== "code" && kind !== "markdown" && kind !== "raw")
        return {
          kind: "unsupported",
          source: undefined,
          outputs: [],
          outputsOmitted: false,
        };
      const source = lines(cell?.source);
      const outputs: unknown[] =
        kind === "code" && Array.isArray(cell?.outputs) ? cell.outputs : [];
      const displayed = outputs.slice(0, remainingOutputs).map(readOutput);
      remainingOutputs -= displayed.length;
      return {
        kind,
        source: source === undefined ? undefined : excerpt(source),
        outputs: displayed,
        outputsOmitted: displayed.length < outputs.length,
      };
    });
  return {
    status: "ready",
    cells,
    cellsOmitted: notebook.cells.length > cells.length,
  };
}
