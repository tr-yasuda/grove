import { useLayoutEffect, useRef, useState } from "react";
import type { ComposeConfig } from "../../../src/modules/compose/api.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";

const baseFileNames = [
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
];
const fieldStyle =
  "m-0 w-full max-w-none! min-w-0 rounded border border-grove-line bg-[#101412] px-2 py-1.5 font-mono text-[13px]";

function failure(result: Exclude<ComposeConfig, { kind: "config" }>) {
  switch (result.kind) {
    case "configFile":
      return tr(
        `${result.path} を読めません。作業ツリー内の通常の YAML ファイルを指定してください。`,
        `Could not read ${result.path}. Choose a regular YAML file in this worktree.`,
      );
    case "configTooLarge":
      return tr(
        `${result.path} は 128 KiB を超えています。`,
        `${result.path} exceeds 128 KiB.`,
      );
    case "invalidConfig":
      return tr(
        `${result.path} を解析できません。1 文書の YAML 1.2 で記述してください。`,
        `Could not parse ${result.path}. Use a single YAML 1.2 document.`,
      );
    case "externalConfig":
      return tr(
        `${result.path} は追加のファイルを参照します。このプレビューでは参照を解決できません。`,
        `${result.path} refers to additional files that this preview cannot resolve.`,
      );
    case "configChanged":
      return tr(
        `${result.path} が取得中に変わりました。構成を再取得してください。`,
        `${result.path} changed while reading the configuration. Load it again.`,
      );
    case "worktree":
      return tr(
        "作業ツリーを確認できません。対象のセッションを開き直してください。",
        "Could not verify the worktree. Open the session again.",
      );
    case "dockerMissing":
      return tr(
        "Docker CLI が見つかりません。Docker が PATH にある環境で Grove を開いてください。",
        "Docker CLI was not found. Launch Grove with Docker on PATH.",
      );
    case "cancelled":
      return tr("取得を中断しました。", "The request was cancelled.");
    case "timeout":
      return tr(
        "構成を8秒以内に取得できませんでした。設定ファイルを確認して再取得してください。",
        "Compose did not return a configuration within 8 seconds. Check the files and try again.",
      );
    case "busy":
      return tr(
        "Docker の別の取得が進行中です。完了後に再試行してください。",
        "Another Docker request is running. Try again when it finishes.",
      );
    default:
      return tr(
        "構成を取得できませんでした。Compose プラグイン、ファイルの順序、プロファイルを確認してください。",
        "Could not load the configuration. Check the Compose plugin, file order, and profiles.",
      );
  }
}

export function ComposeConfigPanel({
  session,
  worktree,
  files,
  close,
}: {
  session: string;
  worktree: string;
  files: readonly string[];
  close: () => void;
}) {
  const [configurationFiles, setConfigurationFiles] = useState(
    () => baseFileNames.find((name) => files.includes(name)) ?? "compose.yaml",
  );
  const [activeProfiles, setActiveProfiles] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ComposeConfig>();
  const [invalidInput, setInvalidInput] = useState(false);
  const request = useRef<string>(undefined);
  const loadButton = useRef<HTMLButtonElement>(null);
  const resultPanel = useRef<HTMLElement>(null);

  useLayoutEffect(
    () => () => {
      const active = request.current;
      request.current = undefined;
      if (active) void call("composeCancel", session, active).catch(() => {});
    },
    [session],
  );
  useLayoutEffect(() => {
    if (result?.kind === "config") resultPanel.current?.focus();
    if (result?.kind === "cancelled") loadButton.current?.focus();
  }, [result]);

  function clearResult() {
    setInvalidInput(false);
    setResult(undefined);
  }

  async function load() {
    if (request.current) return;
    clearResult();
    const selectedFiles = configurationFiles.split("\n").filter(Boolean);
    const profiles = activeProfiles.split(/[,\s]+/u).filter(Boolean);
    if (
      !selectedFiles.length ||
      selectedFiles.length > 8 ||
      new Set(selectedFiles).size !== selectedFiles.length ||
      selectedFiles.some((path) => !/\.ya?ml$/i.test(path)) ||
      profiles.length > 16 ||
      profiles.some((profile) => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(profile))
    ) {
      setInvalidInput(true);
      return;
    }
    const id = crypto.randomUUID();
    request.current = id;
    setPending(true);
    const reply = await call("composeConfig", session, id, {
      files: selectedFiles,
      profiles,
    }).catch(() => ({ kind: "failed" as const }));
    if (request.current !== id) return;
    request.current = undefined;
    setResult(reply);
    setPending(false);
  }

  return (
    <section className="dialog w-[min(48rem,calc(100vw-1.5rem))] overflow-auto p-4 sm:p-5">
      <h2 className="m-0 mb-2 text-base font-semibold">
        {ja("Inspect Docker Compose configuration")}
      </h2>
      <p className="m-0 mb-3 wrap-anywhere text-xs">
        {tr("作業ツリー", "Worktree")}{" "}
        <span className="font-mono">{worktree}</span>
      </p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <label className="grid gap-1">
          {tr(
            "設定ファイル（上から適用）",
            "Configuration files (applied top to bottom)",
          )}
          <textarea
            className={fieldStyle}
            value={configurationFiles}
            rows={3}
            maxLength={32768}
            disabled={pending}
            onChange={(event) => {
              setConfigurationFiles(event.target.value);
              clearResult();
            }}
          />
        </label>
        <label className="grid gap-1">
          {tr(
            "プロファイル（空白またはカンマ区切り）",
            "Profiles (space- or comma-separated)",
          )}
          <input
            className={fieldStyle}
            value={activeProfiles}
            maxLength={4096}
            disabled={pending}
            onChange={(event) => {
              setActiveProfiles(event.target.value);
              clearResult();
            }}
          />
        </label>
        <p className="m-0 text-xs text-[#b1c2b7]">
          {tr(
            "作業ツリーからの相対パスを1行に1件入力します。この確認では .env と起動環境の変数を読みません。",
            "Enter one path per line, relative to the worktree. The preview skips .env and the launch environment.",
          )}
        </p>
        <div className="flex flex-wrap gap-1">
          <button
            className="primary"
            ref={loadButton}
            type="submit"
            aria-disabled={pending}
          >
            {tr("構成を取得", "Load configuration")}
          </button>
          {pending && (
            <button
              type="button"
              onClick={() => {
                if (request.current)
                  void call("composeCancel", session, request.current).catch(
                    () => {},
                  );
              }}
            >
              {tr("中断", "Cancel")}
            </button>
          )}
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </form>
      {pending && (
        <output className="mt-3 block">
          {tr("構成を取得中…", "Loading configuration…")}
        </output>
      )}
      {invalidInput && (
        <p role="alert" className="text-[#ffaaa2]!">
          {tr(
            "異なる YAML ファイルを1〜8件と、有効なプロファイル名を16件まで指定してください。",
            "Enter 1–8 unique YAML files and up to 16 valid profile names.",
          )}
        </p>
      )}
      {result && result.kind !== "config" && (
        <p
          role={result.kind === "cancelled" ? "status" : "alert"}
          className="wrap-anywhere text-[#ffaaa2]!"
        >
          {failure(result)}
        </p>
      )}
      {result?.kind === "config" && (
        <section
          ref={resultPanel}
          tabIndex={-1}
          aria-labelledby="compose-config-result"
          className="mt-4 border-0 border-t border-solid border-grove-line pt-3"
        >
          <h2 id="compose-config-result" className="m-0 wrap-anywhere text-sm">
            {tr("プロジェクト", "Project")}{" "}
            <span className="font-mono">{result.project}</span>
          </h2>
          {!result.services.length && (
            <p className="m-0 mt-2">
              {tr("有効なサービスはありません。", "No services are active.")}
            </p>
          )}
          {result.services.map((service) => (
            <section
              key={service.name}
              className="mt-2 rounded border border-solid border-grove-line bg-[#141a17] p-2"
            >
              <h3 className="m-0 wrap-anywhere font-mono text-[13px]">
                {service.name}
              </h3>
              <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
                {service.image && (
                  <>
                    <dt>{tr("イメージ", "Image")}</dt>
                    <dd className="m-0 wrap-anywhere font-mono">
                      {service.image}
                    </dd>
                  </>
                )}
                {!!service.dependencies.length && (
                  <>
                    <dt>{tr("依存先", "Dependencies")}</dt>
                    <dd className="m-0 wrap-anywhere font-mono">
                      {service.dependencies.join(", ")}
                    </dd>
                  </>
                )}
                {!!service.ports.length && (
                  <>
                    <dt>{tr("公開ポート", "Published ports")}</dt>
                    <dd className="m-0">
                      <ul className="m-0 list-none p-0 font-mono">
                        {service.ports.map(
                          ({ host_ip, published, target, protocol }) => (
                            <li
                              key={JSON.stringify([
                                host_ip,
                                published,
                                target,
                                protocol,
                              ])}
                              className="wrap-anywhere"
                            >
                              {host_ip &&
                                `${host_ip.includes(":") ? `[${host_ip}]` : host_ip}:`}
                              {published && published !== "0"
                                ? `${published} → `
                                : `${tr("自動割り当て", "Auto-assigned")} → `}
                              {target}/{protocol}
                            </li>
                          ),
                        )}
                      </ul>
                    </dd>
                  </>
                )}
              </dl>
            </section>
          ))}
        </section>
      )}
    </section>
  );
}
