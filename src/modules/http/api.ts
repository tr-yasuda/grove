import type { Store } from "../../store.ts";
import { validatePath } from "../git/validation.ts";
import {
  requestAtLine,
  type HttpRequest,
  type HttpPreview,
} from "./request.ts";
import { sendHttp, type HttpResult } from "./transport.ts";

const PREVIEW_LIFETIME_MS = 60_000;

type Selection = { session: string; path: string; confirmation: string };

function matches(
  selection: Selection,
  session: string,
  path: string,
  confirmation: string,
) {
  return (
    selection.session === session &&
    selection.path === path &&
    selection.confirmation === confirmation
  );
}

export class LocalHttp {
  private preview?: Selection & {
    request: HttpRequest;
    expiresAt: number;
    expiration: NodeJS.Timeout;
  };
  private sending?: Selection & { controller: AbortController };

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private assertFile(session: string, path: string) {
    validatePath(path);
    if (!/\.http$/i.test(path) || this.store.get(session).archived)
      throw Error("編集中の .http ファイルを開いてください。");
  }

  private clearPreview() {
    clearTimeout(this.preview?.expiration);
    this.preview = undefined;
  }

  cancelAll() {
    this.clearPreview();
    this.sending?.controller.abort();
  }

  readonly api = {
    httpPreview: (
      session: string,
      path: string,
      confirmation: string,
      source: string,
      line: number,
    ): HttpPreview => {
      this.assertFile(session, path);
      this.clearPreview();
      const result = requestAtLine(source, line);
      if (result.kind === "preview") {
        const expiresAt = performance.now() + PREVIEW_LIFETIME_MS;
        const expiration = setTimeout(
          () => this.clearPreview(),
          PREVIEW_LIFETIME_MS,
        ).unref();
        this.preview = {
          session,
          path,
          confirmation,
          request: structuredClone(result.request),
          expiresAt,
          expiration,
        };
      }
      return result;
    },
    httpSend: async (
      session: string,
      path: string,
      confirmation: string,
    ): Promise<HttpResult> => {
      this.assertFile(session, path);
      const preview = this.preview;
      if (!preview || !matches(preview, session, path, confirmation))
        return { kind: "expired" };
      this.clearPreview();
      if (preview.expiresAt <= performance.now()) return { kind: "expired" };
      if (this.sending) return { kind: "busy" };
      const controller = new AbortController();
      this.sending = { session, path, confirmation, controller };
      try {
        return await sendHttp(preview.request, controller.signal);
      } finally {
        this.sending = undefined;
      }
    },
    httpCancel: (session: string, path: string, confirmation: string) => {
      if (this.preview && matches(this.preview, session, path, confirmation))
        this.clearPreview();
      if (this.sending && matches(this.sending, session, path, confirmation))
        this.sending.controller.abort();
    },
  };
}
