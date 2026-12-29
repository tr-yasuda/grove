import { FileAction, restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { HttpEditorPreview } from "../../../src/modules/http/api.ts";
import type { RejectedMockHeader } from "../../../src/modules/http/mockDefinition.ts";
import type {
  Header,
  RequestProblem,
} from "../../../src/modules/http/request.ts";
import type { HttpResult } from "../../../src/modules/http/transport.ts";
import { call } from "../../shared/bridge.ts";
import { Preview, Run, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { HttpMockPanel } from "./HttpMockPanel.tsx";
import { inspectModulithResponse } from "./modulithResponse.ts";
import { SpringModulithResponse } from "./SpringModulithDependencies.tsx";

type Status = HttpResult | { kind: "sending" };

type RequestView = Omit<
  Extract<HttpEditorPreview, { kind: "preview" }>,
  "kind"
> & {
  kind: "request";
  toMock: boolean;
  result?: Status;
};

type View =
  | { kind: "loading" }
  | { kind: "invalid"; message: string }
  | RequestView;

function problemMessage(problem: RequestProblem) {
  switch (problem) {
    case "fileSize":
      return tr(
        ".http ファイルは512 KiBまでです。",
        ".http files are limited to 512 KiB.",
      );
    case "requestLine":
      return tr(
        "カーソル位置のブロックにメソッドと URL を記述してください。",
        "Enter a method and URL in the block at the cursor.",
      );
    case "destination":
      return tr(
        "http://localhost、http://127.0.0.1、http://[::1] のいずれかを指定してください。",
        "Use http://localhost, http://127.0.0.1, or http://[::1].",
      );
    case "header":
      return tr(
        "ヘッダーの名前と値、重複、接続用のヘッダーを確認してください。",
        "Check header names and values, duplicates, and connection headers.",
      );
    case "headerSize":
      return tr(
        "リクエストのヘッダーは16 KiBまでです。",
        "Request headers are limited to 16 KiB.",
      );
    case "bodySize":
      return tr(
        "リクエストの本文は256 KiBまでです。",
        "Request bodies are limited to 256 KiB.",
      );
    case "unsupported":
      return tr(
        "変数、ファイル参照、スクリプト、HEAD の本文には対応していません。",
        "Variables, file references, scripts, and HEAD bodies are unavailable.",
      );
  }
}

function sendMessage(kind: Exclude<HttpResult["kind"], "response">) {
  switch (kind) {
    case "cancelled":
      return tr(
        "接続を中断しました。サーバーで処理されたか確認してください。",
        "Connection cancelled. Check whether the server processed the request.",
      );
    case "timedOut":
      return tr(
        "10秒で応答を受信できませんでした。サーバーで処理されたか確認してください。",
        "The response did not finish within 10 seconds. Check whether the server processed the request.",
      );
    case "expired":
      return tr(
        "もう一度プレビューを開いてください。",
        "Open a new preview to confirm the request.",
      );
    case "mockChanged":
      return tr(
        "モックが停止または再起動したため送信しませんでした。もう一度プレビューを開いてください。",
        "The mock stopped or restarted. No request was sent. Open a new preview.",
      );
    case "busy":
      return tr(
        "別のリクエストを送信中です。送信が終わったらもう一度プレビューを開いてください。",
        "Another request is running. Open a new preview when it finishes.",
      );
    case "failed":
      return tr(
        "応答を受信できませんでした。再送する前に、サーバーで処理されたか確認してください。",
        "Could not receive the response. Check whether the server processed the request before sending again.",
      );
  }
}

function rejectedHeaderMessage(header: RejectedMockHeader | "Host") {
  switch (header) {
    case "Host":
      return tr(
        "ファイルのホスト名ではモックが HTTP 403 を返します。送信先でローカル API モックを選んでください。",
        "The mock returns HTTP 403 for the hostname in the file. Select the local API mock as the destination.",
      );
    case "Origin":
      return tr(
        "この Origin ではモックが HTTP 403 を返します。Origin を削除するか、モック URL のオリジンに合わせてください。",
        "The mock returns HTTP 403 for this Origin. Remove Origin or match the mock URL's origin.",
      );
    case "Sec-Fetch-Site":
      return tr(
        "この Sec-Fetch-Site ではモックが HTTP 403 を返します。Sec-Fetch-Site を削除してください。",
        "The mock returns HTTP 403 for this Sec-Fetch-Site. Remove Sec-Fetch-Site.",
      );
  }
}

const textPreview = "m-0 wrap-anywhere whitespace-pre-wrap";

function HeaderText({ headers }: { headers: Header[] }) {
  return (
    <pre className={`${textPreview} text-[#b3c5ba]`}>
      {headers.map(([name, value]) => `${name}: ${value}`).join("\n")}
    </pre>
  );
}

function ResponseView({
  response,
  request,
}: {
  response: Extract<HttpResult, { kind: "response" }>;
  request: RequestView["request"];
}) {
  const modulith = useMemo(
    () => inspectModulithResponse(request, response),
    [request, response],
  );
  const body = response.body && (
    <pre className={`${textPreview} mt-1`}>{response.body}</pre>
  );
  return (
    <div className="mt-2 border-t border-grove-line pt-2">
      <output className="block font-semibold text-[#dceae2]">
        HTTP {response.status}
      </output>
      {modulith && <SpringModulithResponse result={modulith} />}
      {body && modulith?.kind === "graph" ? (
        <details className="mt-1">
          <summary className="cursor-pointer">
            {tr("応答本文", "Response body")}
          </summary>
          {body}
        </details>
      ) : (
        body
      )}
      {response.body === null && (
        <p className="m-0 mt-1">
          {tr(
            "本文は表示できない形式です。",
            "The response body is unavailable as text.",
          )}
        </p>
      )}
      {response.truncated && (
        <p className="m-0 mt-1">
          {tr(
            "本文は先頭256 KiBまでです。",
            "Showing the first 256 KiB of the response.",
          )}
        </p>
      )}
      {response.headers.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer">
            {tr("応答ヘッダー", "Response headers")}
          </summary>
          <HeaderText headers={response.headers} />
        </details>
      )}
    </div>
  );
}

function RequestDetails({
  view,
  onDestination,
  onSend,
  onCancel,
}: {
  view: RequestView;
  onDestination: (toMock: boolean) => void;
  onSend: () => void;
  onCancel: () => void;
}) {
  const { request, mockUrl, toMock, result } = view;
  const rejectedHeader = toMock
    ? view.mockRejectedHeader
    : view.fileRejectedHeader;
  const fields = (
    <>
      {request.headers.length > 0 && <HeaderText headers={request.headers} />}
      {request.body && (
        <pre className={`${textPreview} mt-1`}>{request.body}</pre>
      )}
    </>
  );
  return (
    <>
      {mockUrl && !result && (
        <fieldset className="m-0 mb-2 border-0 p-0">
          <legend>{tr("送信先", "Destination")}</legend>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <label className="flex items-center gap-1">
              <input
                type="radio"
                name="http-destination"
                checked={!toMock}
                className="accent-[#84ba96]"
                onChange={() => onDestination(false)}
              />
              {tr("ファイルの URL", "URL in file")}
            </label>
            <label className="flex items-center gap-1">
              <input
                type="radio"
                name="http-destination"
                checked={toMock}
                className="accent-[#84ba96]"
                onChange={() => onDestination(true)}
              />
              {tr(
                "このセッションのローカル API モック",
                "Local API mock in this session",
              )}
            </label>
          </div>
        </fieldset>
      )}
      <p className={`${textPreview} font-mono font-semibold text-[#dceae2]`}>
        {request.method} {toMock ? mockUrl : request.url}
      </p>
      {!result && rejectedHeader && (
        <p className="m-0 mt-1 text-[#f0cd9a]">
          {rejectedHeaderMessage(rejectedHeader)}
        </p>
      )}
      {result
        ? (request.headers.length > 0 || request.body !== "") && (
            <details className="mt-1">
              <summary className="cursor-pointer">
                {tr("リクエストのヘッダーと本文", "Request headers and body")}
              </summary>
              {fields}
            </details>
          )
        : fields}
      {!result && (
        <button
          type="button"
          className={`${editorAction} mt-2 bg-[#284438]`}
          onClick={onSend}
        >
          <Run size={14} aria-hidden="true" />
          {tr("1件を送信", "Send one request")}
        </button>
      )}
      {result?.kind === "sending" && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2">
          <output>{tr("送信中…", "Sending…")}</output>
          <button type="button" className={editorAction} onClick={onCancel}>
            <Square size={14} aria-hidden="true" />
            {tr("送信を中断", "Cancel request")}
          </button>
        </div>
      )}
      {result?.kind === "response" && (
        <ResponseView response={result} request={request} />
      )}
      {result && result.kind !== "sending" && result.kind !== "response" && (
        <p role="alert" className="m-0 mt-2 text-[#ffaaa2]">
          {sendMessage(result.kind)}
        </p>
      )}
    </>
  );
}

export function useHttpRequest(
  session: string,
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const context = useMemo(
    () => ({ session, path, enabled }),
    [session, path, enabled],
  );
  const [state, setState] = useState<{ context: typeof context; view: View }>();
  const [mockPanel, setMockPanel] = useState<{
    session: string;
    context?: typeof context;
  }>();
  const mockOpen = mockPanel?.context === context;
  const mockOpener = useRef<HTMLButtonElement>(null);
  function closeMock(focus: boolean) {
    if (mockOpen) setMockPanel({ session });
    if (focus) restoreFileActionFocus(mockOpener.current);
  }
  const view = state?.context === context ? state.view : undefined;
  function showView(view: View) {
    setState({ context, view });
  }
  const attempt = useRef<{ id: string; sent: boolean; dispose: () => void }>(
    undefined,
  );
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  const releaseAttempt = useCallback(() => {
    const current = attempt.current;
    attempt.current = undefined;
    current?.dispose();
  }, []);

  const offered = enabled && /\.http$/i.test(path);
  useLayoutEffect(() => releaseAttempt, [context, releaseAttempt]);

  const dismiss = useCallback(
    (focus: boolean) => {
      releaseAttempt();
      setState(undefined);
      if (focus) restoreFileActionFocus(opener.current);
    },
    [releaseAttempt],
  );

  const open = view !== undefined;
  useLayoutEffect(() => {
    const section = panel.current;
    if (!open || !section) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      dismiss(true);
    }
    section.addEventListener("keydown", onKeyDown);
    section.focus();
    return () => section.removeEventListener("keydown", onKeyDown);
  }, [open, dismiss]);

  async function preview() {
    const pane = editing.current;
    const model = pane?.getModel();
    const line = pane?.getPosition()?.lineNumber;
    if (!model || !line || pane.getRawOptions().readOnly || attempt.current)
      return;
    const id = crypto.randomUUID();
    const listener = model.onDidChangeContent(() => dismiss(false));
    attempt.current = {
      id,
      sent: false,
      dispose: () => {
        listener.dispose();
        void call("httpCancel", session, path, id).catch(() => {});
      },
    };
    showView({ kind: "loading" });
    try {
      const result = await call(
        "httpPreview",
        session,
        path,
        id,
        model.getValue(undefined, true),
        line,
      );
      if (attempt.current?.id !== id) return;
      showView(
        result.kind === "preview"
          ? { ...result, kind: "request", toMock: false }
          : { kind: "invalid", message: problemMessage(result.problem) },
      );
    } catch {
      if (attempt.current?.id === id)
        showView({
          kind: "invalid",
          message: tr(
            "リクエストを確認できませんでした。",
            "Could not preview the request.",
          ),
        });
    }
  }

  async function send(view: RequestView) {
    const current = attempt.current;
    if (!current || current.sent) return;
    current.sent = true;
    const { id } = current;
    panel.current?.focus();
    showView({ ...view, result: { kind: "sending" } });
    let result: HttpResult;
    try {
      result = view.toMock
        ? await call("httpSend", session, path, id, "mock")
        : await call("httpSend", session, path, id);
    } catch {
      result = { kind: "failed" };
    }
    if (attempt.current?.id === id) showView({ ...view, result });
  }

  function cancelSend() {
    const id = attempt.current?.id;
    if (id) void call("httpCancel", session, path, id).catch(() => {});
    panel.current?.focus();
  }

  if (!offered) return {};

  const label = tr("HTTP リクエスト", "HTTP request");
  const mockLabel = tr("ローカル API モック", "Local API mock");
  return {
    toolbar: (
      <>
        <FileAction terms="HTTP リクエスト HTTP request">
          <button
            ref={opener}
            type="button"
            className={editorAction}
            aria-expanded={!!view}
            onClick={() => {
              closeMock(false);
              if (view) dismiss(true);
              else void preview();
            }}
          >
            <Preview size={14} aria-hidden="true" />
            {label}
          </button>
        </FileAction>
        <FileAction terms="ローカル API モック Local API mock">
          <button
            ref={mockOpener}
            type="button"
            className={editorAction}
            aria-expanded={mockOpen}
            onClick={() => {
              if (mockOpen) closeMock(true);
              else {
                dismiss(false);
                setMockPanel({ session, context });
              }
            }}
          >
            <Run size={14} aria-hidden="true" />
            {mockLabel}
          </button>
        </FileAction>
      </>
    ),
    panel: (
      <>
        {mockPanel?.session === session && (
          <HttpMockPanel
            key={session}
            session={session}
            label={mockLabel}
            open={mockOpen}
            close={() => closeMock(true)}
          />
        )}
        {view && (
          <section
            ref={panel}
            tabIndex={-1}
            aria-label={label}
            className={`${editorPanel} focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
              <h2 className="m-0 text-[13px] font-semibold text-[#dceae2]">
                {label}
                {view.kind === "request" && (
                  <span className="ml-2 font-normal text-[#a8b6ae]">
                    {tr(
                      `${view.request.line} 行目`,
                      `Line ${view.request.line}`,
                    )}
                  </span>
                )}
              </h2>
              <button
                type="button"
                className={editorAction}
                onClick={() => dismiss(true)}
              >
                {tr("閉じる", "Close")}
              </button>
            </div>
            {view.kind === "loading" && (
              <output>{tr("確認中…", "Preparing preview…")}</output>
            )}
            {view.kind === "invalid" && (
              <p role="alert" className="text-[#ffaaa2]">
                {view.message}
              </p>
            )}
            {view.kind === "request" && (
              <RequestDetails
                view={view}
                onDestination={(toMock) => showView({ ...view, toMock })}
                onSend={() => void send(view)}
                onCancel={cancelSend}
              />
            )}
          </section>
        )}
      </>
    ),
  };
}
