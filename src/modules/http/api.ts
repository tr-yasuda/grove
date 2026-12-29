import type { Store } from "../../store.ts";
import { validatePath } from "../git/validation.ts";
import type { HttpMocks } from "./mock.ts";
import {
  rejectedMockHeader,
  type RejectedMockHeader,
} from "./mockDefinition.ts";
import {
  requestAtLine,
  type HttpRequest,
  type HttpPreview,
} from "./request.ts";
import { loopbackEndpoint, sendHttp, type HttpResult } from "./transport.ts";

const PREVIEW_LIFETIME_MS = 60_000;

type Selection = { session: string; path: string; confirmation: string };
export type HttpEditorPreview =
  | (Extract<HttpPreview, { kind: "preview" }> & {
      mockUrl?: string;
      mockRejectedHeader?: RejectedMockHeader;
      fileRejectedHeader?: RejectedMockHeader | "Host";
    })
  | Extract<HttpPreview, { kind: "invalid" }>;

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
    mock?: { id: string; url: string; fileTargetsMock: boolean };
    expiresAt: number;
    expiration: NodeJS.Timeout;
  };
  private sending?: Selection & { controller: AbortController };

  private readonly store: Store;
  private readonly mocks: HttpMocks;

  constructor(store: Store, mocks: HttpMocks) {
    this.store = store;
    this.mocks = mocks;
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
    ): HttpEditorPreview => {
      this.assertFile(session, path);
      this.clearPreview();
      const result = requestAtLine(source, line);
      if (result.kind === "preview") {
        const expiresAt = performance.now() + PREVIEW_LIFETIME_MS;
        const expiration = setTimeout(
          () => this.clearPreview(),
          PREVIEW_LIFETIME_MS,
        ).unref();
        const destination = this.mocks.previewDestination(session);
        const fileUrl = new URL(result.request.url);
        const fileEndpoint = loopbackEndpoint(fileUrl);
        const mock = destination && {
          id: destination.id,
          url: destination.origin + fileUrl.href.slice(fileUrl.origin.length),
          fileTargetsMock:
            fileEndpoint.hostname === destination.hostname &&
            fileEndpoint.port === destination.port,
        };
        this.preview = {
          session,
          path,
          confirmation,
          request: structuredClone(result.request),
          mock,
          expiresAt,
          expiration,
        };
        if (!destination?.available || !mock) return result;
        const headerValue = (key: string) =>
          result.request.headers.find(
            ([name]) => name.toLowerCase() === key,
          )?.[1];
        const mockRejectedHeader = rejectedMockHeader(
          destination.origin,
          headerValue("origin"),
          headerValue("sec-fetch-site"),
        );
        let fileRejectedHeader: RejectedMockHeader | "Host" | undefined;
        if (mock.fileTargetsMock)
          fileRejectedHeader =
            fileUrl.origin === destination.origin ? mockRejectedHeader : "Host";
        return {
          ...result,
          mockUrl: mock.url,
          mockRejectedHeader,
          fileRejectedHeader,
        };
      }
      return result;
    },
    httpSend: async (
      session: string,
      path: string,
      confirmation: string,
      destination?: "mock",
    ): Promise<HttpResult> => {
      this.assertFile(session, path);
      const preview = this.preview;
      if (!preview || !matches(preview, session, path, confirmation))
        return { kind: "expired" };
      this.clearPreview();
      if (preview.expiresAt <= performance.now()) return { kind: "expired" };
      if (this.sending) return { kind: "busy" };
      const mock = preview.mock;
      if (destination === "mock" && !mock) return { kind: "mockChanged" };
      const controller = new AbortController();
      this.sending = { session, path, confirmation, controller };
      try {
        const sessionMock =
          mock && (destination === "mock" || mock.fileTargetsMock)
            ? mock
            : undefined;
        const targetsMock =
          sessionMock !== undefined ||
          this.mocks.hasListeningEndpoint(new URL(preview.request.url));
        const result = sessionMock
          ? await this.mocks.send(
              session,
              sessionMock.id,
              destination === "mock"
                ? { ...preview.request, url: sessionMock.url }
                : preview.request,
              controller.signal,
            )
          : await sendHttp(preview.request, controller.signal);
        return result.kind === "response" && targetsMock
          ? { ...result, source: "mock" }
          : result;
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
