import { useState, type FormEvent } from "react";
import type { LanguageServerConfig } from "../../../src/modules/lsp/contracts.ts";
import { type call } from "../../shared/bridge.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";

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
  const [executable, setExecutable] = useState(defaults.executable);
  const [args, setArgs] = useState(JSON.stringify(defaults.args));
  const [language, setLanguage] = useState(defaults.language);
  const [suffix, setSuffix] = useState(defaults.suffix);
  const [angular, setAngular] = useState(defaults.angularProject !== undefined);
  const [angularProject, setAngularProject] = useState(
    defaults.angularProject ?? ".",
  );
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const parsed: unknown = JSON.parse(args);
      if (
        !Array.isArray(parsed) ||
        parsed.some((argument) => typeof argument !== "string")
      )
        throw Error("Invalid arguments");
      setInvalidArgs(false);
      prepare({
        executable,
        args: parsed,
        ...(angular
          ? { language: "typescript", suffix: ".ts", angularProject }
          : { language, suffix }),
      });
    } catch {
      setInvalidArgs(true);
    }
  }

  if (preview) {
    const scope = preview.config.angularProject;
    return (
      <Modal key="confirm" title={confirmation} close={close}>
        <section className="dialog max-w-[calc(100vw-1.5rem)]">
          <h3>{confirmation}</h3>
          <p>
            {tr(
              "対象の編集中の本文を、未保存の分も含めて送ります。このプログラムはローカルユーザーの権限で動き、作業ツリー外のファイルやネットワークにアクセスできます。信頼できるプログラムと引数を指定してください。",
              "Matching editor buffers, including unsaved changes, are sent to this program. It runs with your local user permissions and can access the network and files outside the worktree. Verify the program and arguments before launching.",
            )}
          </p>
          <dl className="my-3 grid gap-2 wrap-anywhere">
            {[
              [tr("作業ツリー", "Worktree"), preview.cwd],
              [executableLabel, preview.config.executable],
              [argumentsLabel, JSON.stringify(preview.config.args)],
              ...(scope === undefined
                ? [
                    [languageLabel, preview.config.language],
                    [suffixLabel, preview.config.suffix],
                  ]
                : [
                    [angularProjectLabel, scope],
                    [
                      tr("対象ファイル", "Files"),
                      "TypeScript (.ts) / HTML (.html)",
                    ],
                  ]),
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-[#a8b6ae]">{label}</dt>
                <dd className="m-0">
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
          <div className="bar flex justify-end gap-2">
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
              value={executable}
              onChange={(event) => setExecutable(event.target.value)}
              placeholder={tr("例 /usr/bin/gopls", "Example /usr/bin/gopls")}
            />
          </label>
          <label className="grid min-w-0 gap-1">
            {argumentsLabel}
            <input
              required
              disabled={busy}
              value={args}
              onChange={(event) => setArgs(event.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={angular}
              disabled={busy}
              onChange={(event) => setAngular(event.target.checked)}
            />
            Angular Language Service
          </label>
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
          ) : (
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
