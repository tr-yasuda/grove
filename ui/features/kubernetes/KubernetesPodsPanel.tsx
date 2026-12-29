import { useLayoutEffect, useRef, useState } from "react";
import type {
  KubernetesErrorCode,
  KubernetesLogSelection,
  KubernetesResult,
  KubernetesTarget,
} from "../../../src/modules/kubernetes/contracts.ts";
import type { KubernetesPodStatus } from "../../../src/modules/kubernetes/status.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  containerKindLabels,
  containerStateLabels,
  defaultLogHint,
  kubernetesMessages,
  sourceLabel,
} from "./kubernetesText.ts";

type LogSnapshot = { text: string; limited: boolean };
const inputStyle = "m-0! min-w-0 rounded";
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const nameErrors = {
  namespace: tr(
    "名前空間は63文字以内で、小文字の英数字とハイフンを使い、英数字で始めて終えてください。",
    "Use up to 63 lowercase letters, digits, or hyphens for the namespace. Start and end with a letter or digit.",
  ),
  pod: tr(
    "Pod 名は253文字以内で、小文字の英数字、ハイフン、ピリオドを使ってください。ピリオドで区切った部分は英数字で始めて終えてください。",
    "Use up to 253 lowercase letters, digits, hyphens, or dots for the Pod name. Start and end each dot-separated part with a letter or digit.",
  ),
};

export function KubernetesPodsPanel({
  session,
  sessionName,
  close,
}: {
  session: string;
  sessionName: string;
  close: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const bearer = useRef<HTMLInputElement>(null);
  const certificate = useRef<HTMLTextAreaElement>(null);
  const request = useRef<string>(undefined);
  const logOutput = useRef<HTMLPreElement>(null);
  const [pending, setPending] = useState<{
    id: string;
    operation: "status" | "logs";
  }>();
  const [pod, setPod] = useState<KubernetesPodStatus & { address: string }>();
  const [container, setContainer] = useState("");
  const [kind, setKind] = useState<KubernetesLogSelection["kind"]>("default");
  const [log, setLog] = useState<LogSnapshot>();
  const [error, setError] = useState<KubernetesErrorCode>();
  const [invalidName, setInvalidName] = useState<keyof typeof nameErrors>();

  useLayoutEffect(
    () => () => {
      const active = request.current;
      request.current = undefined;
      if (active)
        void call("kubernetesCancel", session, active).catch(() => {});
    },
    [session],
  );

  useLayoutEffect(() => {
    if (log?.text) logOutput.current?.focus();
  }, [log]);

  function clearTarget() {
    setPod(undefined);
    setLog(undefined);
    setError(undefined);
    setInvalidName(undefined);
  }

  function serverChanged() {
    if (bearer.current) bearer.current.value = "";
    if (certificate.current) certificate.current.value = "";
    clearTarget();
  }

  async function read(operation: "status" | "logs") {
    if (request.current || !form.current) return;
    const fields = new FormData(form.current);
    const field = (name: keyof KubernetesTarget) =>
      String(fields.get(name) ?? "").trim();
    const target: KubernetesTarget = {
      server: field("server"),
      namespace: field("namespace"),
      pod: field("pod"),
      token: field("token"),
      ca: field("ca"),
    };
    const invalid = !dnsLabel.test(target.namespace)
      ? "namespace"
      : target.pod.split(".").some((label) => !dnsLabel.test(label))
        ? "pod"
        : undefined;
    if (invalid) {
      setInvalidName(invalid);
      const input = form.current.elements.namedItem(invalid);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }
    setInvalidName(undefined);
    const id = crypto.randomUUID();
    request.current = id;
    setPending({ id, operation });
    setError(undefined);
    setLog(undefined);
    if (operation === "status") setPod(undefined);
    let result: KubernetesResult<KubernetesPodStatus | LogSnapshot>;
    try {
      result =
        operation === "logs" && pod
          ? await call("kubernetesPodLogs", session, id, target, {
              container,
              kind,
              uid: pod.uid,
            })
          : await call("kubernetesPodStatus", session, id, target);
    } catch {
      result = { kind: "http" };
    }
    if (request.current !== id) return;
    request.current = undefined;
    setPending(undefined);
    if (result.kind !== "success") {
      setError(result.kind);
      if (result.kind === "changed" || result.kind === "container")
        setPod(undefined);
      return;
    }
    if ("uid" in result.value) {
      setPod({ ...result.value, address: `${target.namespace}/${target.pod}` });
      setContainer(result.value.containers[0]?.name ?? "");
      setKind("default");
    } else {
      setLog(result.value);
    }
  }

  function cancel(id: string) {
    request.current = undefined;
    setPending(undefined);
    setError("cancelled");
    void call("kubernetesCancel", session, id).catch(() => {});
  }

  return (
    <section className="dialog w-[min(820px,calc(100vw-1.5rem))]! max-h-[84dvh] p-0!">
      <header className="sticky top-0 z-10 flex min-w-0 items-center justify-between gap-3 border-b border-grove-line bg-[#1a201d] px-4 py-3">
        <div className="min-w-0">
          <h2 className="m-0 text-[16px] font-semibold">Kubernetes Pod</h2>
          <div className="truncate text-[12px] text-grove-dim">
            {sessionName}
          </div>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label={tr("Pod パネルを閉じる", "Close Pod panel")}
        >
          {tr("閉じる", "Close")}
        </button>
      </header>
      <div className="grid gap-4 px-4 pb-4 pt-3">
        <form
          ref={form}
          onSubmit={(event) => {
            event.preventDefault();
            void read("status");
          }}
          autoComplete="off"
        >
          <fieldset
            disabled={!!pending}
            className="m-0 grid min-w-0 gap-3 border-0 p-0"
          >
            <label className="grid min-w-0 gap-1">
              {tr("API サーバー", "API server")}
              <input
                name="server"
                className={inputStyle}
                onChange={serverChanged}
                autoComplete="off"
                inputMode="url"
                spellCheck={false}
                maxLength={2048}
                placeholder="https://"
                required
              />
            </label>
            <div className="grid min-w-0 gap-3 min-[460px]:grid-cols-[1fr_2fr]">
              <div className="grid min-w-0 content-start gap-1">
                <label className="grid min-w-0 gap-1">
                  {tr("名前空間", "Namespace")}
                  <input
                    name="namespace"
                    className={inputStyle}
                    defaultValue="default"
                    onChange={clearTarget}
                    spellCheck={false}
                    maxLength={63}
                    required
                    aria-invalid={invalidName === "namespace" || undefined}
                    aria-describedby={
                      invalidName === "namespace"
                        ? "pod-namespace-error"
                        : undefined
                    }
                  />
                </label>
                {invalidName === "namespace" && (
                  <p id="pod-namespace-error" role="alert">
                    {nameErrors.namespace}
                  </p>
                )}
              </div>
              <div className="grid min-w-0 content-start gap-1">
                <label className="grid min-w-0 gap-1">
                  {tr("Pod 名", "Pod name")}
                  <input
                    name="pod"
                    className={inputStyle}
                    onChange={clearTarget}
                    spellCheck={false}
                    maxLength={253}
                    required
                    aria-invalid={invalidName === "pod" || undefined}
                    aria-describedby={
                      invalidName === "pod" ? "pod-name-error" : undefined
                    }
                  />
                </label>
                {invalidName === "pod" && (
                  <p id="pod-name-error" role="alert">
                    {nameErrors.pod}
                  </p>
                )}
              </div>
            </div>
            <details className="rounded border border-grove-line bg-[#171d1a] px-3 py-2">
              <summary className="cursor-pointer">
                {tr("認証と CA", "Authentication and CA")}
              </summary>
              <div className="mt-3 grid gap-3">
                <label className="grid min-w-0 gap-1">
                  {tr("Bearer トークン", "Bearer token")}
                  <input
                    type="password"
                    autoComplete="off"
                    className={inputStyle}
                    ref={bearer}
                    name="token"
                    onChange={clearTarget}
                    maxLength={16_384}
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  {tr("CA 証明書（PEM）", "CA certificate (PEM)")}
                  <textarea
                    ref={certificate}
                    name="ca"
                    onChange={clearTarget}
                    rows={3}
                    maxLength={65_536}
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 resize-y rounded border border-grove-line bg-[#101412] p-2 font-mono"
                  />
                </label>
              </div>
            </details>
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className="primary">
                {tr("状態を取得", "Get status")}
              </button>
            </div>
          </fieldset>
        </form>
        {pending && (
          <div className="flex flex-wrap items-center gap-2">
            <output>
              {pending.operation === "status"
                ? tr("Pod の状態を取得中…", "Reading Pod status…")
                : tr("コンテナのログを取得中…", "Reading container logs…")}
            </output>
            <button type="button" onClick={() => cancel(pending.id)}>
              {tr("中断", "Cancel request")}
            </button>
          </div>
        )}
        {error && (
          <p
            role={
              error === "cancelled" || error === "denied" ? "status" : "alert"
            }
          >
            {kubernetesMessages[error]}
          </p>
        )}
        {pod && (
          <section
            aria-label={tr("Pod の状態", "Pod status")}
            className="grid min-w-0 gap-3 border-t border-grove-line pt-3"
          >
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
              <h2 className="m-0 text-[16px] font-semibold [overflow-wrap:anywhere]">
                {pod.address}
              </h2>
              <span className="rounded border border-grove-line bg-[#17271f] px-2 py-0.5 font-mono text-[#9ee5bb]">
                {pod.phase}
              </span>
            </div>
            <ul className="m-0 grid list-none gap-1 pl-0">
              {pod.containers.map((item) => (
                <li
                  key={item.name}
                  className="grid min-w-0 gap-x-3 gap-y-1 border-b border-grove-line px-1 py-1 min-[540px]:grid-cols-[minmax(10ch,2fr)_minmax(7ch,0.8fr)_minmax(19ch,2.5fr)]"
                >
                  <span className="min-w-0 font-mono [overflow-wrap:anywhere]">
                    {item.name}
                  </span>
                  <span className="text-grove-dim">
                    {containerKindLabels[item.kind]}
                  </span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {containerStateLabels[item.state]}
                    {item.reason && (
                      <span className="ml-2 font-mono text-[#e6bc84]">
                        {item.reason}
                      </span>
                    )}
                    {item.ready !== undefined && (
                      <span className="ml-2 text-grove-dim">
                        {item.ready
                          ? tr("準備完了", "Ready")
                          : tr("準備未完了", "Not ready")}
                      </span>
                    )}
                    {item.restartCount !== undefined && (
                      <span className="ml-2 text-grove-dim">
                        {tr(
                          `再起動 ${item.restartCount} 回`,
                          `Restarts: ${item.restartCount}`,
                        )}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <fieldset
              disabled={!!pending}
              className="m-0 flex min-w-0 flex-wrap items-end gap-3 border-0 p-0"
            >
              <label className="grid min-w-0 grow gap-1">
                {tr("コンテナ", "Container")}
                <select
                  value={container}
                  onChange={(event) => {
                    setContainer(event.target.value);
                    setLog(undefined);
                    setError(undefined);
                  }}
                  className="min-w-0 max-w-full rounded border border-grove-line bg-[#101412] p-2"
                >
                  {pod.containers.map((item) => (
                    <option key={item.name}>{item.name}</option>
                  ))}
                </select>
              </label>
              <label className="grid min-w-0 grow gap-1">
                {tr("ログの種類", "Log source")}
                <select
                  value={kind}
                  aria-describedby={
                    kind === "default"
                      ? "pod-log-source-description"
                      : undefined
                  }
                  onChange={(event) => {
                    setKind(
                      event.target.value === "previous"
                        ? "previous"
                        : "default",
                    );
                    setLog(undefined);
                    setError(undefined);
                  }}
                  className="min-w-0 max-w-full rounded border border-grove-line bg-[#101412] p-2"
                >
                  <option value="default">{sourceLabel.default}</option>
                  <option value="previous">{sourceLabel.previous}</option>
                </select>
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void read("logs")}
              >
                {tr("ログを取得", "Get logs")}
              </button>
            </fieldset>
            {kind === "default" && (
              <p id="pod-log-source-description" className="m-0">
                {defaultLogHint}
              </p>
            )}
          </section>
        )}
        {log && (
          <section
            aria-label={sourceLabel[kind]}
            className="grid min-w-0 gap-2 border-t border-grove-line pt-3"
          >
            <h2 className="m-0 text-[13px] font-semibold">
              {container} · {sourceLabel[kind]}
            </h2>
            {log.limited && (
              <output className="text-grove-dim">
                {tr(
                  "表示上限（500行または 1 MiB）に達しました。",
                  "Reached the display limit of 500 lines or 1 MiB.",
                )}
              </output>
            )}
            {log.text ? (
              <pre
                ref={logOutput}
                tabIndex={-1}
                aria-label={tr("ログ本文", "Log output")}
                className="m-0 max-h-[34dvh] min-w-0 overflow-auto whitespace-pre-wrap rounded border border-grove-line bg-[#111714] px-3 py-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]"
              >
                {log.text}
              </pre>
            ) : (
              <output className="text-grove-dim">
                {tr(
                  "クラスタから空のログが返りました。",
                  "The cluster returned an empty log.",
                )}
              </output>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
