import type { editor } from "monaco-editor/editor/editor.api.js";
import type { RefObject } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  MarkupReferenceButton,
  useMarkupReferences,
  type MarkupResultsProps,
} from "./MarkupReferences.tsx";

const search = (
  session: string,
  path: string,
  requestId: string,
  source: string,
) => call("fxmlReferences", session, path, requestId, source);
const cancelSearch = (session: string, requestId: string) =>
  call("cancelFxmlReferences", session, requestId);
type ResultsProps = MarkupResultsProps<Awaited<ReturnType<typeof search>>>;
type View = ResultsProps["view"];

export function useFxmlReferences(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  return useMarkupReferences({
    session,
    path,
    offered: enabled && /\.fxml$/i.test(path),
    title: tr("FXML の参照", "FXML references"),
    savedSource,
    editing,
    openLocation,
    search,
    cancelSearch,
    Results: FxmlResults,
  });
}

function FxmlResults({ view, open }: ResultsProps) {
  return view.kind === "references" ? (
    <ul className="list-none space-y-1 ps-0">
      <li>
        <MarkupReferenceButton
          label={`fx:controller="${view.controller}"`}
          location={view.location}
          open={open}
        />
      </li>
      {view.actions.map((action, index) => {
        const label = `${action.element}${action.id ? ` (${action.id})` : ""} onAction="#${action.name}"`;
        return (
          <li key={index}>
            {action.kind === "found" ? (
              <MarkupReferenceButton
                label={label}
                location={action.location}
                open={open}
              />
            ) : (
              <p className="mx-[5px] my-0">
                <code>{label}</code>
                <span className="block text-grove-dim">
                  {actionMessage(action.kind)}
                </span>
              </p>
            )}
          </li>
        );
      })}
    </ul>
  ) : (
    <output className="block">{message(view)}</output>
  );
}

function actionMessage(kind: "ambiguous" | "missing" | "unresolved") {
  switch (kind) {
    case "ambiguous":
      return tr(
        "同名のメソッドが複数あります。",
        "Multiple methods have this name.",
      );
    case "missing":
      return tr(
        "コントローラーに対応するメソッドがありません。",
        "No matching method in the controller.",
      );
    case "unresolved":
      return tr(
        "メソッドの引数、公開範囲、または継承先を確認してください。",
        "Check the method parameters, visibility, or superclass.",
      );
  }
}

function message(view: Exclude<View, { kind: "references" }>) {
  switch (view.kind) {
    case "loading":
      return tr("FXML の参照を調べています…", "Inspecting FXML references…");
    case "noController":
      return tr(
        "ルート要素に fx:controller がありません。",
        "The root element has no fx:controller.",
      );
    case "syntax":
      return tr(
        "FXML の構文、名前空間、コントローラー名を確認してください。DOCTYPE を使う文書は解析できません。",
        "Check the FXML syntax, namespace, and controller name. Documents with a DOCTYPE cannot be inspected.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超える FXML は解析できません。",
        "FXML files over 512 KiB cannot be inspected.",
      );
    case "tooManyActions":
      return tr(
        "onAction の参照が 512 件を超えています。",
        "More than 512 onAction references were found.",
      );
    case "projectTooLarge":
      return tr(
        "検索対象の Java ソースが 1,024 ファイルか 16 MiB を超えています。",
        "The Java source search exceeds 1,024 files or 16 MiB.",
      );
    case "incomplete":
      return tr(
        "Java ソースをすべて確認できませんでした。読み込みと構文を確認してください。",
        "Some Java sources could not be checked. Check file access and syntax.",
      );
    case "ambiguous":
      return tr(
        `${view.controller} の宣言が複数あります。`,
        `Multiple declarations match ${view.controller}.`,
      );
    case "missing":
      return tr(
        `${view.controller} が作業ツリーで見つかりません。`,
        `${view.controller} was not found in this worktree.`,
      );
    case "busy":
      return tr(
        "FXML の検索が混み合っています。再検索してください。",
        "FXML inspection is busy. Search again.",
      );
    case "cancelled":
      return tr(
        "FXML の検索を取り消しました。",
        "FXML inspection was cancelled.",
      );
    case "failed":
      return tr(
        "検索できませんでした。JDK 17 以降の java と作業ツリーを確認してください。",
        "Search failed. Check Java from JDK 17 or later and the worktree.",
      );
  }
}
