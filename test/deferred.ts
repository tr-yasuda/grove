// Resolve IPC test replies in a chosen order without relying on timers.
export function deferred<Response>() {
  let resolveReply!: (reply: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    resolveReply = resolve;
  });
  return { promise, resolve: resolveReply };
}
