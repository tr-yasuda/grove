import { parentPort, workerData } from "node:worker_threads";

const messages = parentPort;
const endpoint =
  typeof workerData === "string" ? new URL(workerData) : undefined;
if (
  !messages ||
  endpoint?.protocol !== "ws:" ||
  endpoint.hostname !== "127.0.0.1"
)
  throw Error("ローカル Inspector のソケットが指定されていません。");

const socket = new WebSocket(endpoint);
socket.addEventListener("open", () => messages.postMessage({ kind: "open" }));
socket.addEventListener("close", () =>
  messages.postMessage({ kind: "closed" }),
);
socket.addEventListener("error", () =>
  messages.postMessage({ kind: "closed" }),
);
socket.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
  if (typeof data === "string") messages.postMessage({ kind: "message", data });
});

messages.on("message", (data: unknown) => {
  if (typeof data === "string" && socket.readyState === WebSocket.OPEN)
    socket.send(data);
});
