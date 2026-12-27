import {
  lookupSymbolProject,
  type RetainedDiagnosticProject,
} from "./symbolProject.ts";
import type {
  ReadSymbolFile,
  SymbolWorkerJob,
  SymbolReadReply,
  SymbolWorkerMessage,
} from "./symbolProjectProtocol.ts";

let loadedProject: RetainedDiagnosticProject | undefined;

self.onmessage = async ({ data }: MessageEvent<SymbolWorkerJob>) => {
  const { port } = data;
  const send = (message: SymbolWorkerMessage) => port.postMessage(message);
  const read: ReadSymbolFile = (read) =>
    new Promise<SymbolReadReply>((resolve) => {
      port.onmessage = ({ data }: MessageEvent<SymbolReadReply>) =>
        resolve(data);
      send(read);
    });
  try {
    const result =
      "text" in data
        ? await loadedProject?.analyze(data.text, read)
        : await lookupSymbolProject(data.request, read, (project) => {
            loadedProject = project;
          });
    if (result?.status !== "diagnostics") {
      loadedProject?.dispose();
      loadedProject = undefined;
    }
    send({ kind: "result", result: result ?? { status: "analysisFailed" } });
  } catch {
    loadedProject?.dispose();
    loadedProject = undefined;
    send({ kind: "result", result: { status: "analysisFailed" } });
  } finally {
    port.close();
  }
};
