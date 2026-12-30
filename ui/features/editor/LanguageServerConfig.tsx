import { useState, type FormEvent } from "react";
import type { LanguageServerConfig } from "../../../src/modules/lsp/contracts.ts";
import { type call } from "../../shared/bridge.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";

function parseArguments(source: string): string[] {
  const parsed: unknown = JSON.parse(source);
  if (
    !Array.isArray(parsed) ||
    parsed.some((argument) => typeof argument !== "string")
  )
    throw Error("Invalid arguments");
  return parsed;
}

type Preview = Awaited<ReturnType<typeof call<"languageServerPrepare">>>;
export const configurationTitle = () =>
  tr("言語サーバーを設定", "Configure language server");

export function ConfigureLanguageServer({
  defaults,
  busy,
  error,
  preview,
  close,
  prepare,
  connect,
}: {
  defaults: LanguageServerConfig;
  busy: boolean;
  error: string;
  preview?: Preview;
  close: () => void;
  prepare: (config: LanguageServerConfig) => void;
  connect: (preview: Preview) => void;
}) {
  const initialMode =
    defaults.tailwindStylesheet !== undefined
      ? "tailwind"
      : defaults.angularProject !== undefined
        ? "angular"
        : defaults.jdtBuild
          ? "jdt"
          : "standard";
  const [mode, setMode] = useState(initialMode);
  const [launches, setLaunches] = useState(() => ({
    standard: { executable: "", args: "[]" },
    jdt: { executable: "", args: "[]" },
    angular: { executable: "", args: "[]" },
    tailwind: { executable: "", args: '["--stdio"]' },
    [initialMode]: {
      executable: defaults.executable,
      args: JSON.stringify(defaults.args),
    },
  }));
  const launch = launches[mode];
  const angular = mode === "angular";
  const jdt = mode === "jdt";
  const tailwind = mode === "tailwind";
  const [language, setLanguage] = useState(defaults.language);
  const [suffix, setSuffix] = useState(defaults.suffix);
  const [angularProject, setAngularProject] = useState(
    defaults.angularProject ?? ".",
  );
  const [tailwindStylesheet, setTailwindStylesheet] = useState(
    defaults.tailwindStylesheet ?? "",
  );
  const [tsExecutable, setTsExecutable] = useState(
    defaults.vueTypeScript?.executable ?? "",
  );
  const [tsArgs, setTsArgs] = useState(
    JSON.stringify(defaults.vueTypeScript?.args ?? ["--stdio"]),
  );
  const [tsserver, setTsserver] = useState(
    defaults.vueTypeScript?.tsserver ?? "",
  );
  const [pluginLocation, setPluginLocation] = useState(
    defaults.vueTypeScript?.pluginLocation ?? "",
  );
  const vue = mode === "standard" && language === "vue" && suffix === ".vue";
  const vueTypeScript =
    vue && Boolean(tsExecutable || tsserver || pluginLocation);
  const [invalidArgs, setInvalidArgs] = useState(false);
  const confirmation = tr(
    "言語サーバーの起動を確認",
    "Confirm language server launch",
  );
  const cancel = tr("キャンセル", "Cancel");
  const executableLabel = tr(
    "実行ファイルの絶対パス",
    "Executable absolute path",
  );
  const argumentsLabel = tr(
    "引数（JSON 文字列の配列）",
    "Arguments (JSON array of strings)",
  );
  const languageLabel = tr("LSP 言語 ID", "LSP language ID");
  const suffixLabel = tr("ファイル名の末尾", "File suffix");
  const angularProjectLabel = tr(
    "Angular プロジェクトの相対パス",
    "Angular project relative path",
  );

  const tailwindStylesheetLabel = tr(
    "Tailwind CSS の相対パス",
    "Tailwind CSS relative path",
  );

  const tsExecutableLabel = tr(
    "TypeScript サーバーの絶対パス",
    "TypeScript server absolute path",
  );
  const tsArgumentsLabel = tr(
    "TypeScript サーバーの引数（JSON 文字列の配列）",
    "TypeScript server arguments (JSON array of strings)",
  );
  const tsserverLabel = tr(
    "tsserver.js の絶対パス",
    "tsserver.js absolute path",
  );
  const pluginLabel = tr(
    "Vue TypeScript プラグインの検索先（絶対パス）",
    "Vue TypeScript plugin location (absolute path)",
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const checkedLaunch = {
        executable: launch.executable,
        args: parseArguments(launch.args),
      };
      let configuration: LanguageServerConfig;
      if (angular) {
        configuration = {
          ...checkedLaunch,
          language: "typescript",
          suffix: ".ts",
          angularProject,
        };
      } else if (jdt) {
        configuration = {
          ...checkedLaunch,
          language: "java",
          suffix: ".java",
          jdtBuild: true,
        };
      } else if (tailwind) {
        configuration = {
          ...checkedLaunch,
          language: "typescriptreact",
          suffix: ".tsx",
          tailwindStylesheet,
        };
      } else {
        configuration = {
          ...checkedLaunch,
          language,
          suffix,
          ...(vueTypeScript && {
            vueTypeScript: {
              executable: tsExecutable,
              args: parseArguments(tsArgs),
              pluginLocation,
              tsserver,
            },
          }),
        };
      }
      setInvalidArgs(false);
      prepare(configuration);
    } catch {
      setInvalidArgs(true);
    }
  }

  if (preview) {
    const companion = preview.config.vueTypeScript;
    const scope = preview.config.angularProject;
    const stylesheet = preview.config.tailwindStylesheet;
    const filesLabel = tr("対象ファイル", "Files");
    let targetFields = [
      [languageLabel, preview.config.language],
      [suffixLabel, preview.config.suffix],
    ];
    if (scope !== undefined) {
      targetFields = [
        [angularProjectLabel, scope],
        [filesLabel, "TypeScript (.ts) / HTML (.html)"],
      ];
    } else if (stylesheet !== undefined) {
      targetFields = [
        [tailwindStylesheetLabel, stylesheet],
        [filesLabel, "TSX (.tsx) / HTML (.html)"],
      ];
    }
    return (
      <Modal key="confirm" title={confirmation} close={close}>
        <section
          className={`dialog flex max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden! ${companion ? "w-[680px]!" : ""}`}
        >
          <h3 className="shrink-0">{confirmation}</h3>
          <div className="min-h-0 overflow-auto">
            <p>
              {companion
                ? tr(
                    "対象の編集中の本文を、未保存の分も含めて両方のサーバーに送ります。サーバーはローカルユーザーの権限で動き、作業ツリー外のファイルやネットワークにアクセスできます。実行ファイル、引数、プラグインの検索先を確認してください。",
                    "Matching editor buffers, including unsaved changes, are sent to both servers. The servers run with your local user permissions and can access the network and files outside the worktree. Verify the executables, arguments, and plugin location before launching.",
                  )
                : tr(
                    "対象の編集中の本文を、未保存の分も含めて送ります。このプログラムはローカルユーザーの権限で動き、作業ツリー外のファイルやネットワークにアクセスできます。信頼できるプログラムと引数を指定してください。",
                    "Matching editor buffers, including unsaved changes, are sent to this program. It runs with your local user permissions and can access the network and files outside the worktree. Verify the program and arguments before launching.",
                  )}
            </p>
            {preview.config.jdtBuild && (
              <p>
                {tr(
                  "Grove は JDT LS に自動ビルドを無効にする設定を渡します。取り込みで Eclipse の設定ファイルが更新される場合があります。信頼できるプロジェクトに接続してください。",
                  "Grove tells JDT LS to disable automatic builds. Project import may update the Eclipse configuration files. Connect only to a project you trust.",
                )}
              </p>
            )}
            <dl className="my-3 grid gap-2 wrap-anywhere">
              {[
                [tr("作業ツリー", "Worktree"), preview.cwd],
                [executableLabel, preview.config.executable],
                [argumentsLabel, JSON.stringify(preview.config.args)],
                ...targetFields,
                ...(companion
                  ? [
                      [tsExecutableLabel, companion.executable],
                      [tsArgumentsLabel, JSON.stringify(companion.args)],
                      [tsserverLabel, companion.tsserver],
                      [pluginLabel, companion.pluginLocation],
                    ]
                  : []),
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-[#a8b6ae]">{label}</dt>
                  <dd className="m-0">
                    <code>{value}</code>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="bar flex shrink-0 justify-end gap-2">
            <button type="button" onClick={close}>
              {cancel}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => connect(preview)}
            >
              {tr("標準入出力で起動", "Launch over stdio")}
            </button>
          </div>
        </section>
      </Modal>
    );
  }

  return (
    <Modal title={configurationTitle()} close={close}>
      <form className="dialog max-w-[calc(100vw-1.5rem)]" onSubmit={submit}>
        <h3>{configurationTitle()}</h3>
        <div className="grid gap-2">
          <label className="grid min-w-0 gap-1">
            {executableLabel}
            <input
              required
              disabled={busy}
              value={launch.executable}
              onChange={(event) =>
                setLaunches({
                  ...launches,
                  [mode]: { ...launch, executable: event.target.value },
                })
              }
              placeholder={tr("例 /usr/bin/gopls", "Example /usr/bin/gopls")}
            />
          </label>
          <label className="grid min-w-0 gap-1">
            {argumentsLabel}
            <input
              required
              disabled={busy}
              value={launch.args}
              onChange={(event) =>
                setLaunches({
                  ...launches,
                  [mode]: { ...launch, args: event.target.value },
                })
              }
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={angular}
              disabled={busy}
              onChange={(event) =>
                setMode(event.target.checked ? "angular" : "standard")
              }
            />
            Angular Language Service
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={tailwind}
              disabled={busy}
              onChange={(event) =>
                setMode(event.target.checked ? "tailwind" : "standard")
              }
            />
            Tailwind CSS v4
          </label>
          {defaults.language === "java" && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={jdt}
                disabled={busy}
                onChange={(event) =>
                  setMode(event.target.checked ? "jdt" : "standard")
                }
              />
              Eclipse JDT LS
            </label>
          )}
          {angular ? (
            <label className="grid min-w-0 gap-1">
              {angularProjectLabel}
              <input
                required
                disabled={busy}
                value={angularProject}
                onChange={(event) => setAngularProject(event.target.value)}
              />
            </label>
          ) : tailwind ? (
            <label className="grid min-w-0 gap-1">
              {tailwindStylesheetLabel}
              <input
                required
                disabled={busy}
                value={tailwindStylesheet}
                onChange={(event) => setTailwindStylesheet(event.target.value)}
                placeholder="src/app.css"
              />
            </label>
          ) : jdt ? null : (
            <>
              <label className="grid min-w-0 gap-1">
                {languageLabel}
                <input
                  required
                  disabled={busy}
                  value={language}
                  onChange={(event) => setLanguage(event.target.value)}
                />
              </label>
              <label className="grid min-w-0 gap-1">
                {suffixLabel}
                <input
                  required
                  disabled={busy}
                  value={suffix}
                  onChange={(event) => setSuffix(event.target.value)}
                />
              </label>
              {vue && (
                <fieldset className="grid min-w-0 gap-2">
                  <legend>
                    {tr(
                      "Vue Language Server 3 の TypeScript 連携",
                      "TypeScript integration for Vue Language Server 3",
                    )}
                  </legend>
                  <label className="grid min-w-0 gap-1">
                    {tsExecutableLabel}
                    <input
                      required={vueTypeScript}
                      disabled={busy}
                      value={tsExecutable}
                      onChange={(event) => setTsExecutable(event.target.value)}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1">
                    {tsArgumentsLabel}
                    <input
                      required={vueTypeScript}
                      disabled={busy}
                      value={tsArgs}
                      onChange={(event) => setTsArgs(event.target.value)}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1">
                    {tsserverLabel}
                    <input
                      required={vueTypeScript}
                      disabled={busy}
                      value={tsserver}
                      onChange={(event) => setTsserver(event.target.value)}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1">
                    {pluginLabel}
                    <input
                      required={vueTypeScript}
                      disabled={busy}
                      value={pluginLocation}
                      onChange={(event) =>
                        setPluginLocation(event.target.value)
                      }
                    />
                  </label>
                </fieldset>
              )}
            </>
          )}
        </div>
        {(invalidArgs || error) && (
          <p role="alert">
            {invalidArgs
              ? tr(
                  '引数は ["引数1", "引数2"] の形式で入力してください。',
                  'Enter arguments as ["first", "second"].',
                )
              : error}
          </p>
        )}
        <div className="bar flex justify-end gap-2">
          <button type="button" onClick={close}>
            {cancel}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {tr("実行内容を確認", "Review launch")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
