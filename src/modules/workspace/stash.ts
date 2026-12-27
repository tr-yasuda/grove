import {
  inspectStash,
  listStashes,
  readStashFile,
  type StashGroup,
} from "../git/stash.ts";

type OpenStash = {
  session: string;
  oid: string;
  request: string;
  controller: AbortController;
  inspection: ReturnType<typeof inspectStash>;
  fileRead?: AbortController;
};

export function stashApi(
  ownedCwd: (session: string, signal?: AbortSignal) => Promise<string>,
) {
  let open: OpenStash | undefined;
  return {
    gitStashList: async (session: string) =>
      listStashes(await ownedCwd(session)),
    gitStashChanges: async (session: string, oid: string, request: string) => {
      open?.controller.abort();
      const controller = new AbortController();
      const inspection = ownedCwd(session, controller.signal).then((cwd) =>
        inspectStash(cwd, oid, controller.signal),
      );
      const opened = { session, oid, request, controller, inspection };
      open = opened;
      try {
        const result = await inspection;
        controller.signal.throwIfAborted();
        return result?.changes ?? null;
      } catch (error) {
        if (open === opened) open = undefined;
        throw error;
      }
    },
    gitStashCancel: (session: string, request: string) => {
      if (open?.session !== session || open.request !== request) return;
      open.controller.abort();
      open = undefined;
    },
    gitStashFile: async (
      session: string,
      oid: string,
      group: StashGroup,
      path: string,
      request: string,
    ) => {
      const opened = open;
      if (
        opened?.session !== session ||
        opened.oid !== oid ||
        opened.request !== request
      )
        return null;
      opened.fileRead?.abort();
      const fileRead = new AbortController();
      opened.fileRead = fileRead;
      const signal = AbortSignal.any([
        opened.controller.signal,
        fileRead.signal,
      ]);
      try {
        const inspection = await opened.inspection;
        signal.throwIfAborted();
        if (!inspection) return null;
        const cwd = await ownedCwd(session, signal);
        const file = await readStashFile(cwd, inspection, group, path, signal);
        signal.throwIfAborted();
        if (!file && open === opened) open = undefined;
        return file;
      } finally {
        if (opened.fileRead === fileRead) opened.fileRead = undefined;
      }
    },
  };
}
