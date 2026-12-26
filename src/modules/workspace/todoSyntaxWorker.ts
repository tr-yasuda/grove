import { parentPort } from "node:worker_threads";
import { parse, type ParserPlugin } from "@babel/parser";

export type TodoMarker = { offset: number; text: string };
export type TodoSyntaxRequest = {
  path: string;
  content: string;
  marker: "all" | "TODO" | "FIXME";
  filter: string;
};
export type TodoSyntaxResponse = TodoMarker[] | null;

const taskMarkers = /\b(?:TODO|FIXME)\b/gi;

function findMarkers({
  path,
  content,
  marker,
  filter,
}: TodoSyntaxRequest): TodoMarker[] {
  const plugins: ParserPlugin[] = ["decorators-legacy"];
  if (/\.(?:[cm]?ts|tsx)$/i.test(path))
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/i.test(path) }]);
  if (/\.(?:[cm]?js|jsx|tsx)$/i.test(path)) plugins.push("jsx");
  const { comments } = parse(content, {
    sourceType: "unambiguous",
    errorRecovery: true,
    attachComment: false,
    plugins,
  });
  const markers: TodoMarker[] = [];
  for (const { start, end } of comments ?? []) {
    if (typeof start !== "number" || typeof end !== "number") continue;
    const commentStart = start;
    const comment = content.slice(start, end);
    let candidate: TodoMarker | undefined;
    let descriptionStart = 0;
    function addMarker(descriptionEnd: number) {
      if (
        candidate &&
        (marker === "all" || candidate.text.toUpperCase() === marker) &&
        (!filter ||
          comment
            .slice(descriptionStart, descriptionEnd)
            .toLowerCase()
            .includes(filter))
      )
        markers.push({
          offset: commentStart + candidate.offset,
          text: candidate.text,
        });
    }
    for (const match of comment.matchAll(taskMarkers)) {
      const offset = match.index;
      if (offset === undefined) continue;
      if (candidate) {
        addMarker(offset);
        descriptionStart = offset;
      }
      candidate = { offset, text: match[0] };
    }
    addMarker(comment.length);
  }
  return markers;
}

const requests = parentPort;
if (!requests)
  throw Error("TODO・FIXME の解析は Worker 内で実行してください。");
requests.on("message", (request: TodoSyntaxRequest) => {
  let response: TodoSyntaxResponse;
  try {
    response = findMarkers(request);
  } catch {
    response = null;
  }
  requests.postMessage(response);
});
