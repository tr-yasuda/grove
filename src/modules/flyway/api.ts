import { randomUUID } from "node:crypto";
import { flywayCallbackEvents, type FlywaySqlRequest } from "./names.ts";
import { flywaySqlFile } from "./sqlFiles.ts";

type Confirmation = {
  token: string;
  destination?: { request: FlywaySqlRequest; directory: string };
};

export function flywaySqlApi(
  inWorktree: <T>(
    session: string,
    use: (cwd: string) => Promise<T>,
  ) => Promise<T>,
  writable: (session: string) => boolean,
) {
  const pending = new Map<string, Confirmation>();
  let generation = 0;
  const api = {
    listFlywayCallbackEvents: () => flywayCallbackEvents,
    previewFlywaySql: async (session: string, request: FlywaySqlRequest) => {
      const preview: Confirmation = { token: randomUUID() };
      pending.set(session, preview);
      try {
        const result = await inWorktree(session, (cwd) =>
          flywaySqlFile(cwd, request),
        );
        if (pending.get(session) !== preview)
          return { status: "expired" as const };
        if (result.status !== "ready") return result;
        preview.destination = { request, directory: result.directory };
        return {
          status: "ready" as const,
          path: result.path,
          confirmation: preview.token,
        };
      } finally {
        if (!preview.destination && pending.get(session) === preview)
          pending.delete(session);
      }
    },
    cancelFlywaySqlPreview: (session: string, confirmation: string) => {
      if (pending.get(session)?.token === confirmation) pending.delete(session);
    },
    createFlywaySql: async (session: string, confirmation: string) => {
      const preview = pending.get(session);
      if (preview?.token !== confirmation || !preview.destination)
        return { status: "expired" as const };
      pending.delete(session);
      const { request, directory } = preview.destination;
      const accepted = generation;
      return inWorktree(session, (cwd) =>
        flywaySqlFile(cwd, request, {
          directory,
          writable: () => generation === accepted && writable(session),
        }),
      );
    },
  };
  return {
    api,
    reset() {
      generation++;
      pending.clear();
    },
  };
}
