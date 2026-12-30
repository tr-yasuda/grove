const EXECUTION_MS = 5000;

export type WorkerFailure = "failed" | "timeout" | "limit";

type WorkerRequest =
  | { source: string; validate: true }
  | {
      source: string;
      validate: false;
      input: unknown;
      resultLimit?: number;
    };

export function runIsolatedTextWorker(
  request: WorkerRequest,
  signal: AbortSignal,
  message: (failure: WorkerFailure) => string,
) {
  if (signal.aborted) return Promise.reject(Error(message("failed")));
  return new Promise<string>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.src = "./plugin.html";
    const channel = new MessageChannel();
    const deadline = performance.now() + EXECUTION_MS;
    const fail = () => rejectWith("failed");
    const timer = setTimeout(() => rejectWith("timeout"), EXECUTION_MS);
    function rejectWith(failure: WorkerFailure) {
      cleanup();
      reject(Error(message(failure)));
    }
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      frame.onload = null;
      channel.port1.onmessage = null;
      channel.port1.close();
      channel.port2.close();
      frame.remove();
    }
    signal.addEventListener("abort", fail, { once: true });
    channel.port1.onmessage = ({ data }) => {
      if (performance.now() >= deadline) return rejectWith("timeout");
      if (data === false) return rejectWith("limit");
      if (typeof data !== "string") return fail();
      cleanup();
      resolve(data);
    };
    frame.onload = () => {
      if (performance.now() >= deadline) return rejectWith("timeout");
      frame.contentWindow?.postMessage(request, "*", [channel.port2]);
    };
    document.body.append(frame);
  });
}
