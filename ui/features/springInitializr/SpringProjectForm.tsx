import { useState } from "react";
import type { springInitializrOptions } from "../../../src/modules/springInitializr/client.ts";
import type { SpringProjectChoice } from "../../../src/modules/springInitializr/requests.ts";
import type { SpringProjectResult } from "../../../src/modules/springInitializr/project.ts";
import { call } from "../../shared/bridge.ts";
import { FolderOpen } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type Options = Awaited<ReturnType<typeof springInitializrOptions>>;
type Result = SpringProjectResult | { kind: "invalid" | "choose-failed" };

type Props = {
  options: Options;
  close: () => void;
  onCreating: (creating: boolean) => void;
  selectRepository: (path: string) => void;
};
export function springProjectProblem(result: Result | undefined) {
  switch (result?.kind) {
    case "choose-failed":
      return tr(
        "親フォルダーを選択できませんでした。",
        "Couldn't open the folder picker.",
      );
    case "invalid":
      return tr(
        "Group ID と Artifact ID の形式を確認してください。",
        "Check the Group ID and Artifact ID format.",
      );
    case "selection-expired":
      return tr(
        "作成先の選択をやり直してください。",
        "Choose the parent folder again.",
      );
    case "busy":
      return tr(
        "別の Spring プロジェクトを作成中です。",
        "A Spring project is already being created.",
      );
    case "unsupported":
      return tr(
        "Spring プロジェクトの作成は Linux で使えます。",
        "Spring project creation is available on Linux.",
      );
    case "publication-unavailable":
      return tr(
        "この保存先では安全に公開できません。Python 3 とファイルシステムの対応を確認してください。",
        "This destination cannot safely publish the project. Check Python 3 and filesystem support.",
      );
    case "publish-uncertain":
      return tr(
        "作成結果を確定できませんでした。再試行する前に、指定先にプロジェクトがあるか確認してください。",
        "Couldn't verify the outcome. Check the destination for a project before trying again.",
      );
    case "publish-conflict":
      return tr(
        "保存先には別のフォルダーが作成されました。初期コミット済みのプロジェクトは下の場所に保存しました。",
        "The destination became occupied. Your project with its initial commit is in the folder below.",
      );
    case "publish-failed":
      return tr(
        "プロジェクトを指定した保存先に移動できませんでした。Python 3 とファイルシステムの対応を確認してください。生成物は下の場所にあります。",
        "Couldn't move the project into its destination. Check Python 3 and filesystem support. Your project is in the folder below.",
      );
    case "destination-unavailable":
      return tr(
        "保存先を作成できません。親フォルダーの書き込み権限を確認し、未使用の名前を指定してください。",
        "Couldn't create the destination. Check the parent folder permissions and choose an unused name.",
      );
    case "destination-changed":
      return tr(
        "作成中に保存先が移動または置き換えられました。親フォルダーと、移動したフォルダーの中身を確認してください。",
        "The destination moved or was replaced during creation. Check the parent folder and the contents of the moved folder.",
      );
    case "download-failed":
      return tr(
        "生成データを取得できませんでした。通信環境と、選んだ版・依存関係の組み合わせを確認してください。",
        "Couldn't download the project. Check the connection and the combination of versions and dependencies.",
      );
    case "archive-invalid":
      return tr(
        "取得したデータを Maven プロジェクトとして読み込めませんでした。生成を再試行できます。",
        "Couldn't read the download as a Maven project. You can try generating it again.",
      );
    case "write-failed":
      return tr(
        "書き込みが途中で止まりました。作成済みのファイルは下のフォルダーにあります。",
        "Writing stopped partway through. Files already written are in the folder below.",
      );
    case "git-failed":
      return tr(
        "ファイルは保存しました。初期コミットを作れなかったので、下のフォルダーで Git の状態を確認してください。",
        "The files were saved. Check Git in the folder below to complete the initial commit.",
      );
    default:
      return undefined;
  }
}

function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

function VersionSelect({
  label,
  values,
  value,
  select,
}: {
  label: string;
  values: Options["bootVersion"]["values"];
  value: string;
  select: (value: string) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1">
      {label}
      <select
        className="w-full"
        value={value}
        onChange={(event) => select(event.target.value)}
      >
        {values.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SpringProjectForm({
  options,
  close,
  onCreating,
  selectRepository,
}: Props) {
  const [groupId, setGroupId] = useState(options.groupId);
  const [artifactId, setArtifactId] = useState(options.artifactId);
  const [bootVersion, setBootVersion] = useState(options.bootVersion.default);
  const [javaVersion, setJavaVersion] = useState(options.javaVersion.default);
  const [dependencies, setDependencies] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [parent, setParent] = useState<SpringProjectChoice>();
  const [busy, setBusy] = useState<"choose" | "create">();
  const [result, setResult] = useState<Result>();
  const message = springProjectProblem(result);
  const filter = query.trim().toLowerCase();
  const dependencyLimitReached = dependencies.length >= options.dependencyLimit;
  const selectedDependencies = options.dependencies
    .flatMap(({ values }) => values)
    .filter(({ id }) => dependencies.includes(id));
  const visibleGroups = options.dependencies
    .map(({ name, values }) => ({
      name,
      values: values.filter((option) =>
        [name, option.id, option.name, option.description].some((text) =>
          text?.toLowerCase().includes(filter),
        ),
      ),
    }))
    .filter(({ values }) => values.length > 0);

  async function chooseParent() {
    setBusy("choose");
    setResult(undefined);
    try {
      const chosen = await call("chooseSpringProjectParent");
      if (chosen) setParent(chosen);
    } catch {
      setResult({ kind: "choose-failed" });
    } finally {
      setBusy(undefined);
    }
  }

  async function createProject() {
    if (!parent || busy) return;
    setBusy("create");
    setResult(undefined);
    onCreating(true);
    try {
      setResult(
        await call("createSpringProject", {
          parentId: parent.id,
          groupId,
          artifactId,
          bootVersion,
          javaVersion,
          dependencies,
        }),
      );
    } catch {
      setResult({ kind: "invalid" });
    } finally {
      setBusy(undefined);
      onCreating(false);
    }
  }

  if (result?.kind === "created")
    return (
      <>
        <output>
          {tr(
            "プロジェクトと初期コミットを作成しました。",
            "Project created with its initial commit.",
          )}
        </output>
        <code className="wrap-anywhere">{result.path}</code>
        <div className="bar">
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
          <button
            type="button"
            className="primary push"
            ref={focusOnMount}
            onClick={() => selectRepository(result.path)}
          >
            {tr("新規セッションに使う", "Use in a new session")}
          </button>
        </div>
      </>
    );

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void createProject();
      }}
    >
      <p className="m-0">Maven · Java · Jar</p>
      <fieldset
        disabled={busy !== undefined}
        className="m-0 grid min-w-0 gap-3 border-0 p-0"
      >
        <div className="grid grid-cols-2 gap-3">
          <VersionSelect
            label="Spring Boot"
            values={options.bootVersion.values}
            value={bootVersion}
            select={setBootVersion}
          />
          <VersionSelect
            label="Java"
            values={options.javaVersion.values}
            value={javaVersion}
            select={setJavaVersion}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="min-w-0">
            Group ID
            <input
              ref={focusOnMount}
              required
              className="mb-0!"
              maxLength={128}
              value={groupId}
              onChange={(event) => setGroupId(event.target.value)}
            />
          </label>
          <label className="min-w-0">
            Artifact ID
            <input
              required
              className="mb-0!"
              maxLength={96}
              value={artifactId}
              onChange={(event) => setArtifactId(event.target.value)}
            />
          </label>
        </div>
        <details className="group">
          <summary className="cursor-pointer wrap-anywhere">
            {tr("依存関係", "Dependencies")} ({dependencies.length})
            {selectedDependencies.length > 0 && (
              <span className="ml-2 text-grove-dim group-open:hidden">
                {selectedDependencies.map(({ name }) => name).join(", ")}
              </span>
            )}
          </summary>
          <label className="mt-2 block">
            {tr("依存関係を検索", "Search dependencies")}
            <input
              type="search"
              className="mb-1!"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {dependencyLimitReached && (
            <output>
              {tr(
                "依存関係の選択数が上限に達しました。",
                "The dependency selection limit has been reached.",
              )}
            </output>
          )}
          <div className="max-h-32 overflow-auto">
            {visibleGroups.length === 0 && (
              <p>
                {tr(
                  "一致する依存関係がありません。",
                  "No matching dependencies.",
                )}
              </p>
            )}
            {visibleGroups.map(({ name, values }) => (
              <fieldset key={name} className="m-0 grid gap-1 border-0 p-0">
                <legend className="pt-2 text-xs font-medium">{name}</legend>
                {values.map((dependency) => (
                  <label key={dependency.id} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="m-0.5! w-auto! accent-grove-green"
                      checked={dependencies.includes(dependency.id)}
                      disabled={
                        dependencyLimitReached &&
                        !dependencies.includes(dependency.id)
                      }
                      onChange={(event) =>
                        setDependencies(
                          event.target.checked
                            ? [...dependencies, dependency.id]
                            : dependencies.filter((id) => id !== dependency.id),
                        )
                      }
                    />
                    <span className="min-w-0">
                      {dependency.name}
                      {dependency.description && (
                        <span className="block text-xs opacity-75">
                          {dependency.description}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        </details>
        <div className="grid gap-1">
          <p className="m-0">{tr("ローカルの保存先", "Local destination")}</p>
          {parent && (
            <code className="wrap-anywhere">
              {parent.path.replace(/\/$/, "")}/{artifactId}
            </code>
          )}
          <button
            type="button"
            className="justify-self-start"
            onClick={chooseParent}
          >
            <FolderOpen />
            {tr("親フォルダーを選択", "Choose parent folder")}
          </button>
        </div>
      </fieldset>
      <p className="m-0">
        {tr(
          "上のプロジェクト設定と依存関係を start.spring.io に送ります。保存先は端末内で使います。Grove 名義で初期コミットを作ります。",
          "Sends the project settings and dependencies above to start.spring.io. The destination stays local. Grove authors the initial commit.",
        )}
      </p>
      {message && (
        <div role="alert">
          {message}
          {result && "path" in result && (
            <code className="block wrap-anywhere">{result.path}</code>
          )}
        </div>
      )}
      <div className="bar">
        <button type="button" onClick={close} disabled={busy === "create"}>
          {tr("閉じる", "Close")}
        </button>
        <button
          type="submit"
          className="primary push"
          disabled={!parent || busy !== undefined}
        >
          {busy === "create"
            ? tr("作成中…", "Creating…")
            : tr("作成して初期コミット", "Create and commit")}
        </button>
      </div>
    </form>
  );
}
