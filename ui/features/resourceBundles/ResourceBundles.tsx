import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  BundleChoices,
  BundleFile,
  BundleIssue,
  BundleReport,
  BundleRequest,
  BundleValue,
  PropertyDefinition,
} from "../../../src/modules/resourceBundles/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorAction, editorToolbar } from "../editor/editorStyles.ts";
import { BundleTable } from "./BundleTable.tsx";
import { TranslationKeyTemplate } from "./TranslationKeyTemplate.tsx";

const title = tr("翻訳差分", "Translation comparison");
const ROWS_PER_PAGE = 75;
const control =
  "min-w-0 max-w-full border border-grove-line bg-grove-dark px-2 py-1";

type Props = {
  session: string;
  path: string;
  review?: BundleRequest["review"];
  reference?: {
    key: string;
    resourceRoot: string;
    sourceFile: NonNullable<WorktreeLocation["sourceFile"]>;
  };
  openLocation: (
    location: WorktreeLocation,
    signal: AbortSignal,
    report: (message: string) => void,
  ) => Promise<boolean>;
};

export function ResourceBundles(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`${editorToolbar} border-t bg-[#161c18]`}>
      <button
        type="button"
        className={editorAction}
        onClick={() => setOpen(true)}
      >
        {title}
      </button>
      {open && <BundleDialog {...props} close={() => setOpen(false)} />}
    </div>
  );
}

function describeIssue(issue: BundleIssue) {
  const location = issue.line ? `${issue.path}:${issue.line}` : issue.path;
  const message = {
    invalid: tr("Unicode エスケープが不正です。", "Malformed Unicode escape."),
    unreadable: tr(
      "ファイルを読み込めませんでした。",
      "Could not read the file.",
    ),
    changed: tr(
      "ファイルが変更されました。再読み込みしてください。",
      "Files changed. Refresh the comparison.",
    ),
    "source-changed": tr(
      "Java ファイルが変わりました。変更を再読み込みし、Java のキーから探し直してください。",
      "The Java file changed. Refresh changes and search again from the Java key.",
    ),
    limit: tr(
      "比較できるサイズの上限を超えました。",
      "The comparison exceeds the size limit.",
    ),
  }[issue.issue];
  return `${location} · ${message}`;
}

export function BundleDialog({
  session,
  path,
  review,
  reference,
  openLocation,
  close,
}: Props & { close: () => void }) {
  const [root, setRoot] = useState<string>();
  const [locale, setLocale] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [response, setResponse] = useState<{
    key: string;
    result: BundleReport | BundleIssue;
  }>();
  const [choices, setChoices] = useState<BundleChoices>();
  const [filter, setFilter] = useState("");
  const [changedBaseOnly, setChangedBaseOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [source, setSource] = useState<{
    value: BundleValue;
    definition: PropertyDefinition;
  }>();
  const [navigationError, setNavigationError] = useState("");
  const navigation = useRef<AbortController | undefined>(undefined);
  const back = useRef<HTMLButtonElement>(null);
  const definitionButton = useRef<HTMLElement | undefined>(undefined);
  const referenceKey = reference?.key;
  const referencePath = reference?.sourceFile.path;
  const referenceVersion = reference?.sourceFile.version;
  const oldRevision = review?.base;
  const newRevision = review?.target;
  const oldPath = review?.oldPath;
  const requestKey = JSON.stringify([
    root,
    locale,
    refresh,
    referenceKey,
    referencePath,
    referenceVersion,
    oldRevision,
    newRevision,
    oldPath,
  ]);
  const report = response?.key === requestKey ? response.result : undefined;
  const table = report && "rows" in report ? report : undefined;
  const localeFile = table?.localeFile;
  const localeShadowedBy = table?.localeShadowedBy;
  const hasExplicitTranslation = table?.rows[0]?.explicit !== undefined;
  const query = filter.toLowerCase();
  const filtered =
    table?.rows.filter(
      (row) =>
        row.key.toLowerCase().includes(query) &&
        (!changedBaseOnly || row.translationUnchanged),
    ) ?? [];
  const matchedRows = filtered.slice(
    page * ROWS_PER_PAGE,
    (page + 1) * ROWS_PER_PAGE,
  );
  const pages = Math.max(1, Math.ceil(filtered.length / ROWS_PER_PAGE));

  useEffect(() => {
    let current = true;
    const versions =
      oldRevision && newRevision
        ? { base: oldRevision, target: newRevision, oldPath }
        : undefined;
    const request = {
      path,
      ...(root && { root }),
      ...(referenceKey !== undefined &&
        referencePath &&
        referenceVersion && {
          reference: {
            key: referenceKey,
            sourceFile: { path: referencePath, version: referenceVersion },
          },
        }),
      ...(locale && { locale }),
      ...(versions && { review: versions }),
    };
    void call("resourceBundle", session, request).then(
      (result) => {
        if (!current) return;
        setResponse({ key: requestKey, result });
        const nextChoices = "rows" in result ? result : result.choices;
        if (nextChoices) setChoices(nextChoices);
      },
      () => {
        if (current)
          setResponse({
            key: requestKey,
            result: { issue: "unreadable", path },
          });
      },
    );
    return () => {
      current = false;
    };
  }, [
    session,
    path,
    root,
    locale,
    referenceKey,
    referencePath,
    referenceVersion,
    oldRevision,
    newRevision,
    oldPath,
    requestKey,
  ]);
  useLayoutEffect(() => () => navigation.current?.abort(), []);
  useLayoutEffect(() => {
    if (source) back.current?.focus();
    else if (definitionButton.current?.isConnected)
      definitionButton.current.focus();
  }, [source]);

  function resetPosition() {
    navigation.current?.abort();
    setNavigationError("");
    definitionButton.current = undefined;
    setSource(undefined);
    setPage(0);
  }

  async function openDefinition(
    value: BundleValue,
    definition: PropertyDefinition,
  ) {
    const { file } = value;
    if (file.revision || !file.editorCompatible) {
      navigation.current?.abort();
      setNavigationError("");
      definitionButton.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined;
      setSource({ value, definition });
      return;
    }
    await openFile(file, definition.line);
  }

  async function openFile(file: BundleFile, line: number) {
    navigation.current?.abort();
    setNavigationError("");
    const request = new AbortController();
    navigation.current = request;
    if (
      (await openLocation(
        {
          session,
          path: file.path,
          line,
          version: file.version,
          ...(reference && { sourceFile: reference.sourceFile }),
        },
        request.signal,
        setNavigationError,
      )) &&
      !request.signal.aborted
    )
      close();
  }

  return (
    <Modal title={title} close={close}>
      <section
        className={`dialog relative flex w-[min(980px,calc(100vw-1.5rem))] flex-col gap-3 overflow-hidden p-3 whitespace-normal sm:p-4 ${reference ? "h-[min(440px,78dvh)]" : "h-[min(680px,78dvh)]"}`}
      >
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="m-0 text-base font-semibold">{title}</h2>
            <div
              className="mt-1 wrap-anywhere font-mono text-xs text-grove-dim"
              title={path}
            >
              {path}
            </div>
          </div>
          <button type="button" className={editorAction} onClick={close}>
            {tr("完了", "Done")}
          </button>
        </header>
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2 text-xs">
          {choices && (
            <>
              {!reference && (
                <label className="grid min-w-0 max-w-full gap-1">
                  {tr("基準バンドル", "Base bundle")}
                  <select
                    className={control}
                    value={root ?? choices.root}
                    onChange={(event) => {
                      resetPosition();
                      setRoot(event.target.value);
                      setLocale(undefined);
                    }}
                  >
                    {choices.roots.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="grid gap-1">
                {tr("ロケール", "Locale")}
                <select
                  className={control}
                  value={locale ?? choices.locale ?? ""}
                  disabled={choices.locales.length === 0}
                  onChange={(event) => {
                    resetPosition();
                    setLocale(event.target.value);
                  }}
                >
                  {choices.locales.length === 0 && (
                    <option value="">{tr("候補なし", "None found")}</option>
                  )}
                  {choices.locales.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button
            type="button"
            className={editorAction}
            onClick={() => {
              resetPosition();
              setRefresh((retries) => retries + 1);
            }}
          >
            {tr("再読み込み", "Refresh")}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-grove-dim">
          <span>
            {review
              ? tr(
                  `レビュー ${oldRevision?.slice(0, 8)} → ${newRevision?.slice(0, 8)}`,
                  `Review ${oldRevision?.slice(0, 8)} → ${newRevision?.slice(0, 8)}`,
                )
              : tr("作業ツリーに保存済みの内容", "Saved worktree files")}
          </span>
          <span>
            {tr(
              "同じフォルダーの .properties · JDK 21 の候補順",
              "Same-folder .properties · JDK 21 candidate order",
            )}
          </span>
        </div>
        {reference && (
          <div className="text-xs text-grove-dim">
            <div className="wrap-anywhere">
              {tr("リソースルート", "Resources root")}{" "}
              <code>{reference.resourceRoot}</code>
            </div>
            <div>
              {tr(
                "実行時の値はクラス形式のバンドル、クラスパス、既定ロケールでも変わります。",
                "Class bundles, the classpath, and the default locale can change the runtime value.",
              )}
            </div>
          </div>
        )}
        {report && "issue" in report && (
          <div role="alert" className="wrap-anywhere text-[#ffaaa2]">
            {describeIssue(report)}
          </div>
        )}
        {navigationError && (
          <div role="alert" className="wrap-anywhere text-[#ffaaa2]">
            {navigationError}
          </div>
        )}
        {!report && (
          <output className="text-grove-dim">
            {tr("読み込み中…", "Loading…")}
          </output>
        )}
        {table && !table.rootPresent && (
          <div className="wrap-anywhere text-amber-200">
            {tr(
              "比較先に基準バンドルがありません。",
              "The base bundle is absent in the comparison target.",
            )}
          </div>
        )}
        {table?.locale && !table.localePresent && (
          <div className="wrap-anywhere text-amber-200">
            {tr(
              `${table.locale} のファイルが比較先にありません。候補順で見つかった定義を表示します。`,
              `No ${table.locale} file in the comparison target. Showing definitions found in candidate order.`,
            )}
          </div>
        )}
        {table && !table.locale && (
          <div className="text-grove-dim">
            {tr(
              "この基準バンドルのロケールファイルが見つかりません。",
              "No locale files were found for this base bundle.",
            )}
          </div>
        )}
        {localeShadowedBy && (
          <div className="wrap-anywhere text-xs text-amber-200">
            {tr(
              `候補順では ${localeShadowedBy} が先に選ばれます。`,
              `Candidate order selects ${localeShadowedBy} first.`,
            )}
          </div>
        )}
        {reference && localeFile && !localeFile.editorCompatible && (
          <div className="text-xs text-amber-200">
            {localeFile.encoding === "iso-8859-1"
              ? tr(
                  "このファイルは ISO-8859-1 です。文字コードを保てるエディターで編集してから再読み込みしてください。",
                  "This file uses ISO-8859-1. Edit it in an editor that preserves the encoding, then refresh.",
                )
              : tr(
                  "このファイルは Grove で編集できません。別のエディターで編集してから再読み込みしてください。",
                  "Edit this file in another editor, then refresh.",
                )}
          </div>
        )}
        {reference &&
          table?.locale &&
          !hasExplicitTranslation &&
          !localeShadowedBy && (
            <TranslationKeyTemplate
              key={table.locale}
              translationKey={reference.key}
              openLocale={
                localeFile?.editorCompatible
                  ? {
                      name:
                        localeFile.path.split("/").at(-1) ?? localeFile.path,
                      open: () => void openFile(localeFile, 1),
                    }
                  : undefined
              }
            />
          )}
        {source ? (
          <section
            className="min-h-0 overflow-auto rounded border border-grove-line p-3"
            aria-label={tr("定義行", "Definition line")}
          >
            <button
              ref={back}
              type="button"
              className={editorAction}
              onClick={() => setSource(undefined)}
            >
              {tr("比較に戻る", "Back to comparison")}
            </button>
            <div className="mt-2 wrap-anywhere font-mono text-xs text-grove-dim">
              {source.value.file.path}:{source.definition.line} ·{" "}
              {source.value.file.revision?.slice(0, 8) ??
                source.value.file.encoding}
            </div>
            <pre className="whitespace-pre-wrap wrap-anywhere font-mono text-[#d6e2d9]">
              {source.definition.sourceText}
            </pre>
          </section>
        ) : undefined}
        {table && (table.locale || reference) && (
          <div className={source ? "hidden" : "contents"}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {!reference && (
                <label className="flex items-center gap-2">
                  {tr("キーで絞り込み", "Filter keys")}
                  <input
                    className="m-0! w-36! px-2! py-1!"
                    value={filter}
                    onChange={(event) => {
                      setPage(0);
                      setFilter(event.target.value);
                    }}
                  />
                </label>
              )}
              {review && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="m-0! w-auto!"
                    checked={changedBaseOnly}
                    onChange={(event) => {
                      setPage(0);
                      setChangedBaseOnly(event.target.checked);
                    }}
                  />
                  {tr(
                    "基準文が変わり、訳文は同じ",
                    "Base text changed, translation stayed the same",
                  )}
                </label>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto rounded border border-grove-line">
              {matchedRows.length ? (
                <BundleTable
                  baseOnly={!table.locale}
                  rows={matchedRows}
                  open={(value, definition) =>
                    void openDefinition(value, definition)
                  }
                />
              ) : (
                <div className="p-3 text-grove-dim">
                  {tr("該当するキーがありません。", "No matching keys.")}
                </div>
              )}
            </div>
            {pages > 1 && (
              <div className="flex justify-end gap-2 text-xs text-grove-dim">
                <button
                  type="button"
                  className={editorAction}
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  {tr("前へ", "Previous")}
                </button>
                <output className="self-center">
                  {page + 1} / {pages}
                </output>
                <button
                  type="button"
                  className={editorAction}
                  disabled={page + 1 >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  {tr("次へ", "Next")}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
