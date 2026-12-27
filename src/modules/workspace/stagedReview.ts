import {
  inspectStagedReview,
  readStagedReviewFile,
} from "../git/stagedReview.ts";

type OpenReview = {
  session: string;
  request: string;
  controller: AbortController;
  inspection: ReturnType<typeof inspectStagedReview>;
  fileRead?: AbortController;
};

export function stagedReviewApi(
  queuedRead: <T>(
    id: string,
    read: (cwd: string) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  // Only one staged review dialog can be open in the desktop window. A new
  // list invalidates the previous dialog's access to its listed objects.
  let open: OpenReview | undefined;
  return {
    gitStagedChanges: async (session: string, request: string) => {
      open?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      const inspection = queuedRead(
        session,
        (cwd) => inspectStagedReview(cwd, signal),
        signal,
      );
      const review = { session, request, controller, inspection };
      open = review;
      try {
        const { head, entries, renameDetectionUnavailable } = await inspection;
        signal.throwIfAborted();
        return {
          head,
          files: entries.map(({ file }) => file),
          renameDetectionUnavailable,
        };
      } catch (error) {
        if (open === review) open = undefined;
        throw error;
      }
    },
    gitStagedCancel: (session: string, request: string) => {
      if (open?.session !== session || open.request !== request) return;
      open.controller.abort();
      open = undefined;
    },
    gitStagedFile: async (session: string, request: string, path: string) => {
      const review = open;
      if (review?.session !== session || review.request !== request)
        return null;
      review.fileRead?.abort();

      const fileRead = new AbortController();
      review.fileRead = fileRead;
      const signal = AbortSignal.any([
        review.controller.signal,
        fileRead.signal,
      ]);
      try {
        const { entries } = await review.inspection;
        signal.throwIfAborted();
        const entry = entries.find(({ file }) => file.path === path);
        if (!entry || entry.file.unsupportedLabel || entry.file.status === "U")
          throw Error("選んだファイルのステージ済み差分を表示できません。");

        const content = await queuedRead(
          session,
          (cwd) => readStagedReviewFile(cwd, entry, signal),
          signal,
        );
        signal.throwIfAborted();
        return content;
      } finally {
        if (review.fileRead === fileRead) review.fileRead = undefined;
      }
    },
  };
}
