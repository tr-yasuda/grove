import type { editor } from "monaco-editor/editor/editor.api.js";
import type { RefObject } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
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
) => call("faceletsReferences", session, path, requestId, source);
const cancelSearch = (session: string, requestId: string) =>
  call("cancelFaceletsReferences", session, requestId);
type ResultsProps = MarkupResultsProps<Awaited<ReturnType<typeof search>>>;
type View = ResultsProps["view"];

export function useFaceletsReferences(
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
    offered:
      enabled &&
      /(?:^|\/)src\/main\/webapp\//u.test(path) &&
      /\.xhtml$/iu.test(path),
    title: tr("Facelets の EL 参照", "Facelets EL references"),
    savedSource,
    editing,
    openLocation,
    search,
    cancelSearch,
    Results: FaceletsResults,
  });
}

function FaceletsResults({ view, open }: ResultsProps) {
  if (view.kind !== "references")
    return <output className="block">{message(view.kind)}</output>;
  return (
    <ul className="list-none space-y-2 ps-0">
      {view.references.map((reference, index) => (
        <li key={index}>
          <p className="m-0 font-medium">
            <code>{`${reference.element} value="${reference.expression}"`}</code>
          </p>
          {reference.beans.length === 0 && (
            <p className="m-0 text-grove-dim">
              {tr(
                "候補にできる @Named クラスが見つかりません。Bean 名と、親クラス・インターフェースを解決できるか確認してください。",
                "No @Named class could be confirmed. Check the bean name and whether its superclass and interfaces can be resolved.",
              )}
            </p>
          )}
          {reference.beans.map(({ name, location, getters, setters }) => (
            <div
              className="ms-3"
              key={`${location.path}:${location.line}:${location.column}`}
            >
              <MarkupReferenceButton
                label={`${tr("Bean クラス", "Bean class")} · ${name}`}
                location={location}
                open={open}
              />
              <AccessorDeclarations
                label={tr("読取", "Read")}
                candidates={getters}
                unavailable={tr(
                  "getter の直接宣言が見つかりません。",
                  "No directly declared getter found.",
                )}
                open={open}
              />
              {reference.writable && (
                <AccessorDeclarations
                  label={tr("書込", "Write")}
                  candidates={setters}
                  unavailable={tr(
                    "setter の直接宣言が見つかりません。",
                    "No directly declared setter found.",
                  )}
                  open={open}
                />
              )}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

function AccessorDeclarations({
  label,
  candidates,
  unavailable,
  open,
}: {
  label: string;
  candidates: readonly { name: string; location: WorktreeLocation }[];
  unavailable: string;
  open: (location: WorktreeLocation) => Promise<void>;
}) {
  if (candidates.length === 0)
    return (
      <p className="mx-[5px] my-0 text-grove-dim">
        {label} · {unavailable}
      </p>
    );
  return candidates.map(({ name, location }) => (
    <MarkupReferenceButton
      key={`${location.line}:${location.column}`}
      label={`${label} · ${name}`}
      location={location}
      open={open}
      showColumn={candidates.length > 1}
    />
  ));
}

function message(kind: Exclude<View["kind"], "references">) {
  switch (kind) {
    case "loading":
      return tr(
        "Facelets の式を調べています…",
        "Inspecting Facelets expressions…",
      );
    case "syntax":
      return tr(
        "XHTML の構文を確認してください。DOCTYPE は宣言だけの <!DOCTYPE html> を使えます。",
        "Check the XHTML syntax. The only supported DOCTYPE is a bare <!DOCTYPE html>.",
      );
    case "noReferences":
      return tr(
        "h:inputText または h:outputText の value に、対応する Bean 名とプロパティの式が見つかりません。",
        "No supported bean-and-property expression was found in h:inputText or h:outputText.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超える XHTML は解析できません。",
        "XHTML files over 512 KiB cannot be inspected.",
      );
    case "tooDeep":
      return tr(
        "XHTML の要素の入れ子が深すぎます。",
        "The XHTML has too many levels of nested elements.",
      );
    case "tooManyReferences":
      return tr(
        "対象の式が 512 件を超えています。",
        "More than 512 supported expressions were found.",
      );
    case "tooManyDeclarations":
      return tr(
        "Java の宣言候補が多すぎます。",
        "There are too many Java declaration candidates.",
      );
    case "outsideRoot":
      return tr(
        "src/main/webapp の XHTML を開いてください。",
        "Open an XHTML file in src/main/webapp.",
      );
    case "projectMissingDirectory":
      return tr(
        "同じモジュールに src/main/java がありません。",
        "This module has no src/main/java directory.",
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
    case "busy":
      return tr(
        "検索が混み合っています。再検索してください。",
        "Search is busy. Search again.",
      );
    case "cancelled":
      return tr("検索を取り消しました。", "Search was cancelled.");
    case "jdk":
    case "failed":
      return tr(
        "検索できませんでした。JDK 17 以降の java と作業ツリーを確認してください。",
        "Search failed. Check Java from JDK 17 or later and the worktree.",
      );
  }
}
