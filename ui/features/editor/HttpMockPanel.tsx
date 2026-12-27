import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  HttpMock,
  HttpMockRoute,
} from "../../../src/modules/http/mockDefinition.ts";
import { call } from "../../shared/bridge.ts";
import { Run, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";

const methods: HttpMockRoute["method"][] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
];
const field =
  "mt-1 block min-w-0 rounded border border-solid border-grove-line bg-[#101613] px-2 py-1 text-[#dceae2] disabled:opacity-65";

type MockStatus =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "archived" }
  | { kind: "ready"; mock?: HttpMock };

export function HttpMockPanel({
  session,
  label,
  open,
  close,
}: {
  session: string;
  label: string;
  open: boolean;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const loadedMockId = useRef<string>(undefined);
  const [state, setState] = useState<MockStatus>({ kind: "loading" });
  const [method, setMethod] = useState<HttpMockRoute["method"]>("GET");
  const [path, setPath] = useState("/");
  const [status, setStatus] = useState("200");
  const [body, setBody] = useState('{\n  "ok": true\n}');
  const [pending, setPending] = useState(false);
  const [statusRequest, setStatusRequest] = useState(0);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const mock = state.kind === "ready" ? state.mock : undefined;
  const url = mock ? mock.origin + mock.route.path : "";
  const changed =
    !mock || Number(status) !== mock.route.status || body !== mock.route.body;

  useLayoutEffect(() => {
    if (open) panel.current?.focus();
  }, [open]);
  useEffect(() => {
    const section = panel.current;
    if (!open || !section) return;
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    section.addEventListener("keydown", dismissOnEscape);
    return () => section.removeEventListener("keydown", dismissOnEscape);
  }, [open, close]);
  useEffect(() => {
    if (!open || pending) return;
    let current = true;
    void call("httpMockStatus", session).then(
      (status) => {
        if (!current) return;
        if (status.kind === "archived") {
          loadedMockId.current = undefined;
          setState(status);
          setCopied(false);
          setError("");
          return;
        }
        const mock = status.kind === "running" ? status.mock : undefined;
        setState({ kind: "ready", mock });
        if (loadedMockId.current === mock?.id) return;
        loadedMockId.current = mock?.id;
        setCopied(false);
        if (mock) {
          setMethod(mock.route.method);
          setPath(mock.route.path);
          setStatus(String(mock.route.status));
          setBody(mock.route.body);
        }
      },
      () => {
        if (current) setState({ kind: "unavailable" });
      },
    );
    return () => {
      current = false;
    };
  }, [open, pending, session, statusRequest]);

  function checkStatus() {
    panel.current?.focus();
    setCopied(false);
    setError("");
    setState({ kind: "loading" });
    setStatusRequest((request) => request + 1);
  }

  async function applyResponse() {
    if (pending || state.kind !== "ready") return;
    const response = { status: Number(status), body };
    if ([204, 205, 304].includes(response.status)) {
      setError(
        tr(
          "JSON 本文を返せるステータスを指定してください。",
          "Enter a status that allows a JSON body.",
        ),
      );
      return;
    }
    try {
      JSON.parse(body);
    } catch {
      setError(
        tr(
          "応答本文に有効な JSON を入力してください。",
          "Enter valid JSON for the response body.",
        ),
      );
      return;
    }
    setPending(true);
    setError("");
    setCopied(false);
    try {
      if (mock) {
        await call("httpMockUpdate", session, mock.id, response);
        setState({
          kind: "ready",
          mock: { ...mock, route: { ...mock.route, ...response } },
        });
      } else {
        const started = await call("httpMockStart", session, {
          method,
          path,
          ...response,
        });
        loadedMockId.current = started.id;
        setState({ kind: "ready", mock: started });
      }
      const section = panel.current;
      if (section && !section.hidden) {
        section.scrollTop = 0;
        section.focus({ preventScroll: true });
      }
    } catch {
      setError(
        tr(
          "設定を反映できませんでした。URL のパス、ステータス、256 KiB 以内の JSON 本文を確認してください。",
          "Could not apply the configuration. Check the URL path, status, and JSON body (up to 256 KiB).",
        ),
      );
      setState({ kind: "loading" });
    } finally {
      setPending(false);
    }
  }

  async function stop() {
    if (!mock || pending) return;
    setPending(true);
    setCopied(false);
    setError("");
    try {
      await call("httpMockStop", session, mock.id);
      loadedMockId.current = undefined;
      setState({ kind: "ready" });
    } catch {
      setError(
        tr(
          "モックの停止を確認できませんでした。",
          "Could not confirm that the mock stopped.",
        ),
      );
      setState({ kind: "loading" });
    } finally {
      setPending(false);
    }
  }

  async function copyUrl() {
    if (!mock) return;
    setCopied(false);
    try {
      await navigator.clipboard.writeText(url);
      if (loadedMockId.current === mock.id) setCopied(true);
    } catch {
      if (loadedMockId.current !== mock.id) return;
      const input = urlField.current;
      input?.focus();
      input?.select();
      setError(
        tr(
          "URL を選択しました。コピーしてください。",
          "The URL is selected. Copy it using the keyboard.",
        ),
      );
    }
  }

  return (
    <section
      ref={panel}
      hidden={!open}
      tabIndex={-1}
      aria-label={label}
      className={`${editorPanel} flex-none focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
      style={{ maxHeight: "56%" }}
    >
      <div className="sticky top-0 z-10 -mx-[14px] mb-2 bg-[#141b18] px-[14px] pb-1">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="m-0 text-[13px] font-semibold text-[#dceae2]">
            {label}
          </h2>
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {state.kind === "ready" && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <output aria-live="polite" className="font-semibold text-[#dceae2]">
              {pending
                ? tr("処理中…", "Working…")
                : mock
                  ? tr(
                      `実行中 · HTTP ${mock.route.status}`,
                      `Running · HTTP ${mock.route.status}`,
                    )
                  : tr("停止中", "Stopped")}
            </output>
            {mock && (
              <>
                <button
                  type="button"
                  className={editorAction}
                  disabled={pending}
                  onClick={() => void stop()}
                >
                  <Square size={14} aria-hidden="true" />
                  {tr("停止する", "Stop mock")}
                </button>
                <button
                  type="button"
                  className={editorAction}
                  disabled={pending}
                  onClick={checkStatus}
                >
                  {tr("状態を確認", "Check status")}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {mock && (
        <div className="mb-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-36 flex-1">
              {tr("モック URL", "Mock URL")}
              <input
                ref={urlField}
                readOnly
                className={`${field} w-full font-mono`}
                value={url}
              />
            </label>
            <button
              type="button"
              className={editorAction}
              disabled={pending}
              onClick={() => void copyUrl()}
            >
              {tr("URL をコピー", "Copy URL")}
            </button>
          </div>
          <output className="block text-grove-dim">
            {copied && tr("URL をコピーしました", "URL copied")}
          </output>
        </div>
      )}
      {state.kind === "loading" && (
        <output>{tr("モックの状態を確認中…", "Checking mock status…")}</output>
      )}
      {state.kind === "unavailable" && (
        <div>
          <p role="alert" className="m-0 text-[#ffaaa2]">
            {tr(
              "モックの状態を確認できませんでした。",
              "Could not check the mock status.",
            )}
          </p>
          <button type="button" className={editorAction} onClick={checkStatus}>
            {tr("状態を確認", "Check status")}
          </button>
        </div>
      )}
      {state.kind === "archived" && (
        <p>
          {tr(
            "モックを起動するには、アーカイブしたセッションを復元してください。",
            "Restore the archived session to start a mock.",
          )}
        </p>
      )}
      {state.kind === "ready" && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (changed) void applyResponse();
          }}
        >
          <fieldset disabled={pending} className="m-0 min-w-0 border-0 p-0">
            <div className="flex flex-wrap items-end gap-2">
              {mock ? (
                <div>
                  {tr("メソッド", "Method")}
                  <code className={`${field} w-24 font-mono`}>
                    {mock.route.method}
                  </code>
                </div>
              ) : (
                <label>
                  {tr("メソッド", "Method")}
                  <select
                    className={`${field} w-28 max-w-none font-mono`}
                    value={method}
                    onChange={(event) => {
                      const selected = methods.find(
                        (value) => value === event.target.value,
                      );
                      if (selected) setMethod(selected);
                    }}
                  >
                    {methods.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="min-w-28 flex-1">
                {tr("パス", "Path")}
                <input
                  className={`${field} w-full font-mono`}
                  value={path}
                  readOnly={!!mock}
                  required
                  pattern="/.*"
                  onChange={(event) => setPath(event.target.value)}
                />
              </label>
              <label>
                {tr("ステータス", "Status")}
                <input
                  className={`${field} w-23 font-mono`}
                  type="number"
                  min={200}
                  max={599}
                  value={status}
                  required
                  onChange={(event) => setStatus(event.target.value)}
                />
              </label>
            </div>
            <label className="mt-2 block">
              {tr("JSON 本文", "JSON body")}
              <textarea
                className={`${field} w-full resize-y font-mono`}
                rows={3}
                value={body}
                required
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
            <p className="my-1">
              {tr(
                "モックデータには機密情報を含めないでください。",
                "Use mock data that contains no secrets.",
              )}
            </p>
            <button type="submit" className={editorAction} disabled={!changed}>
              <Run size={14} aria-hidden="true" />
              {mock
                ? tr("応答を更新", "Update response")
                : tr("起動する", "Start mock")}
            </button>
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="my-1 text-[#ffaaa2]">
          {error}
        </p>
      )}
    </section>
  );
}
