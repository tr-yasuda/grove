import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { GroupsReply, GroupsRequest } from "./groups.worker.ts";

const GROUP_TIMEOUT_MS = 8_000;
type GroupCommand = Exclude<GroupsRequest, { kind: "openGroups" }>;

export function useSnapshotGroupsWorker(
  bytes: ArrayBuffer,
  tableIndex: number,
  tableId: string,
  onReply: (reply: Exclude<GroupsReply, { kind: "failed" }>) => void,
) {
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<"failed" | "timedOut">();
  const connection = useRef<(request: GroupCommand) => void>(undefined);
  const receive = useEffectEvent(onReply);

  useLayoutEffect(() => {
    let worker: Worker | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let expected: GroupsReply["kind"] | undefined;
    function disconnect() {
      if (!active) return;
      active = false;
      clearTimeout(deadline);
      connection.current = undefined;
      if (!worker) return;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
    function fail(reason: "failed" | "timedOut") {
      if (!active) return;
      disconnect();
      setPending(false);
      setFailure(reason);
    }
    function send(request: GroupsRequest, transfer: Transferable[] = []) {
      if (!active || expected) return;
      expected =
        request.kind === "openGroups"
          ? "columns"
          : request.kind === "group"
            ? "groups"
            : request.kind;
      setPending(true);
      deadline = setTimeout(() => fail("timedOut"), GROUP_TIMEOUT_MS);
      try {
        worker?.postMessage(request, transfer);
      } catch {
        fail("failed");
      }
    }

    queueMicrotask(() => {
      if (!active) return;
      try {
        worker = new Worker(new URL("./groups.worker.ts", import.meta.url), {
          type: "module",
        });
        worker.onerror = () => fail("failed");
        worker.onmessageerror = () => fail("failed");
        worker.onmessage = ({ data }: MessageEvent<GroupsReply>) => {
          if (!active) return;
          if (data.kind === "failed" || data.kind !== expected) {
            fail("failed");
            return;
          }
          clearTimeout(deadline);
          expected = undefined;
          receive(data);
          setPending(false);
        };
        connection.current = send;
        const workerBytes = bytes.slice(0);
        send({ kind: "openGroups", bytes: workerBytes, tableIndex, tableId }, [
          workerBytes,
        ]);
      } catch {
        fail("failed");
      }
    });
    return disconnect;
  }, [attempt, bytes, tableId, tableIndex]);

  return {
    pending,
    failure,
    send: (request: GroupCommand) => connection.current?.(request),
    retry() {
      setFailure(undefined);
      setPending(true);
      setAttempt((current) => current + 1);
    },
  };
}
