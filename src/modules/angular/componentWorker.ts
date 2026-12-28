import { parentPort } from "node:worker_threads";
import { angularComponents } from "./componentResources.ts";

export type AngularSyntaxRequest = { path: string; content: string };
export type AngularSyntaxResponse =
  | ReturnType<typeof angularComponents>
  | undefined;

const requests = parentPort;
if (!requests) throw Error("Angular の宣言は Worker で解析してください。");
requests.on("message", ({ path, content }: AngularSyntaxRequest) => {
  let result: AngularSyntaxResponse;
  try {
    result = angularComponents(path, content);
  } catch {
    result = undefined;
  }
  requests.postMessage(result);
});
