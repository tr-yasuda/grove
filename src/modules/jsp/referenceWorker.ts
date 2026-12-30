import { parentPort, workerData } from "node:worker_threads";
import { jspReferenceAt } from "./referenceSyntax.ts";
import type { JspReference } from "./referenceAttributes.ts";

const { path, source, cursor, descriptor, kind } = workerData as {
  path: string;
  source: string;
  cursor: number;
  descriptor?: string;
  kind?: JspReference;
};
if (!parentPort) throw Error("JSP の構文は Worker で調べてください。");
parentPort.postMessage(jspReferenceAt(path, source, cursor, descriptor, kind));
