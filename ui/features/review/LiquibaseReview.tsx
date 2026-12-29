import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  LiquibaseIssueCode,
  LiquibaseLocation,
  LiquibaseResult,
} from "../../../src/modules/liquibase/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { SourceExcerpt, sourceExcerpt } from "../build/SourceExcerpt.tsx";

const title = tr("Liquibase の差分", "Liquibase changes");
const pathLimit = 512;
const worktreeLabel = tr("作業ツリー", "Worktree");
const baselineLabel = tr("比較元", "Baseline");
const declarationLink =
  "min-w-0 text-left wrap-anywhere underline decoration-grove-dim underline-offset-2 hover:text-white";

export type OpenLiquibaseLocation = (
  location: WorktreeLocation,
  signal: AbortSignal,
  report: (message: string) => void,
) => Promise<boolean>;

type Props = {
  session: string;
  base: string;
  current?: string;
  openLocation: OpenLiquibaseLocation;
};

export function LiquibaseReview(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        Liquibase
      </button>
      {open && <LiquibaseDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function LiquibaseDialog({
  session,
  base,
  current,
  openLocation,
  close,
}: Props & { close: () => void }) {
  const [changelog, setChangelog] = useState(
    current && /\.(xml|ya?ml)$/i.test(current) ? current : "",
  );
  const [searchRoot, setSearchRoot] = useState(".");
  const [result, setResult] = useState<LiquibaseResult>();
  const [comparing, setComparing] = useState(false);
  const [source, setSource] = useState<{
    location: LiquibaseLocation;
    rows: NonNullable<ReturnType<typeof sourceExcerpt>>;
  }>();
  const [sourceError, setSourceError] = useState("");
  const pending = useRef<string | undefined>(undefined);
  const navigation = useRef<AbortController | undefined>(undefined);
  const sourceButton = useRef<HTMLElement | undefined>(undefined);
  const backButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(
    () => () => {
      navigation.current?.abort();
      const request = pending.current;
      pending.current = undefined;
      if (request)
        void call("cancelLiquibase", session, request).catch(() => {});
    },
    [session],
  );

  useLayoutEffect(() => {
    if (source) backButton.current?.focus();
    else if (sourceButton.current?.isConnected) sourceButton.current.focus();
  }, [source]);

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    navigation.current?.abort();
    sourceButton.current = undefined;
    setSourceError("");
    const root = changelog;
    if (!/\.(xml|ya?ml)$/i.test(root)) {
      setResult(undefined);
      setSourceError(
        tr(
          "XML または YAML のルート changelog を指定してください。",
          "Enter the root XML or YAML changelog.",
        ),
      );
      return;
    }
    const request = crypto.randomUUID();
    pending.current = request;
    setResult(undefined);
    setComparing(true);
    const response = await call(
      "compareLiquibase",
      session,
      { base, changelog: root, searchRoot },
      request,
    ).catch((): LiquibaseResult => ({ kind: "unavailable" }));
    if (pending.current !== request) return;
    pending.current = undefined;
    setResult(response);
    setComparing(false);
  }

  async function openDeclaration(
    location: LiquibaseLocation,
    baseline: boolean,
  ) {
    navigation.current?.abort();
    setSourceError("");
    setSource(undefined);
    const request = new AbortController();
    navigation.current = request;
    const unreadable = tr(
      "宣言を開けませんでした。比較をやり直してください。",
      "Could not open the declaration. Compare again and retry.",
    );
    if (!baseline) {
      try {
        const opened = await openLocation(
          { session, ...location },
          request.signal,
          setSourceError,
        );
        if (opened && !request.signal.aborted) close();
      } catch {
        if (!request.signal.aborted) setSourceError(unreadable);
      }
      return;
    }
    sourceButton.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    try {
      const { before } = await call(
        "gitRevisionFile",
        session,
        base,
        base,
        location.path,
        null,
      );
      if (request.signal.aborted) return;
      const rows = sourceExcerpt(before, location.line);
      if (rows) setSource({ location, rows });
      else setSourceError(unreadable);
    } catch {
      if (!request.signal.aborted) setSourceError(unreadable);
    }
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid max-h-[90dvh] w-[min(760px,94vw)] min-w-0 gap-3 overflow-y-auto text-sm">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <strong>{title}</strong>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <p className="m-0 wrap-anywhere">
          {baselineLabel} <code title={base}>{base.slice(0, 12)}</code>
          {" → "}
          {tr("作業ツリーの保存済みファイル", "Saved worktree files")}
        </p>
        <div className={source ? "hidden" : "contents"}>
          <form
            onSubmit={compare}
            className="grid min-w-0 gap-x-3 sm:grid-cols-[2fr_1fr]"
          >
            <label className="min-w-0">
              {tr("ルート changelog", "Root changelog")}
              <input
                required
                maxLength={pathLimit}
                value={changelog}
                disabled={comparing}
                onChange={(event) => {
                  navigation.current?.abort();
                  setChangelog(event.currentTarget.value);
                  setResult(undefined);
                  setSourceError("");
                }}
                placeholder="db/changelog.xml"
              />
            </label>
            <label className="min-w-0">
              {tr("検索ディレクトリー", "Search directory")}
              <input
                required
                maxLength={pathLimit}
                value={searchRoot}
                disabled={comparing}
                onChange={(event) => {
                  navigation.current?.abort();
                  setSearchRoot(event.currentTarget.value);
                  setResult(undefined);
                  setSourceError("");
                }}
              />
            </label>
            <p className="sm:col-span-2">
              {tr(
                "どちらも作業ツリーからの相対パスで指定します。作業ツリー全体を検索する場合は . を指定します。",
                "Enter both paths relative to the worktree. Use . to search from the worktree root.",
              )}
            </p>
            <button
              type="submit"
              className="primary justify-self-start"
              disabled={comparing}
            >
              {tr("比較する", "Compare")}
            </button>
          </form>
          {comparing && (
            <output>
              {tr("changelog を比較中…", "Comparing changelogs…")}
            </output>
          )}
          {result &&
            (result.kind === "compared" ? (
              <LiquibaseChanges
                result={result}
                open={(location, baseline) =>
                  void openDeclaration(location, baseline)
                }
              />
            ) : (
              <p role="alert" className="m-0 wrap-anywhere">
                {failureLabels[result.kind]}
              </p>
            ))}
        </div>
        {source && (
          <section
            aria-label={tr("比較元の宣言", "Baseline declaration")}
            className="grid min-w-0 gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="wrap-anywhere">
                {source.location.path}:{source.location.line}
              </code>
              <button
                ref={backButton}
                type="button"
                onClick={() => setSource(undefined)}
              >
                {tr("差分に戻る", "Back to changes")}
              </button>
            </div>
            <SourceExcerpt
              rows={source.rows}
              line={source.location.line}
              className="m-0 overflow-x-auto rounded border border-grove-line p-2 text-xs"
            />
          </section>
        )}
        {sourceError && (
          <p role="alert" className="m-0 wrap-anywhere">
            {sourceError}
          </p>
        )}
      </section>
    </Modal>
  );
}

const failureLabels = {
  inputChanged: tr(
    "読み込み中に作業ツリーが変わりました。保存が終わってから比較し直してください。",
    "The worktree changed while reading. Wait for saves to finish, then compare again.",
  ),
  invalidBaseline: tr(
    "比較元を読み込めません。ローカルのコミットか、このセッションのチェックポイントを選んでください。",
    "Could not read the baseline. Select a local commit or a checkpoint from this session.",
  ),
  unavailable: tr(
    "比較を開始できません。指定したパスとセッションの作業ツリーを確認してください。",
    "Could not start the comparison. Check the paths and the session worktree.",
  ),
  busy: tr(
    "前の比較が終了してから比較し直してください。",
    "Wait for the previous comparison to finish, then try again.",
  ),
  cancelled: tr("比較を中止しました。", "Comparison cancelled."),
};

const issueLabels: Record<LiquibaseIssueCode, string> = {
  missingRoot: tr(
    "指定したルート changelog が両方の版にありません。",
    "The root changelog is missing from both versions.",
  ),
  missingInclude: tr(
    "include の参照先がありません。",
    "The included changelog is missing.",
  ),
  optionalInclude: tr(
    "任意の include の参照先がありません。",
    "The optional include is missing.",
  ),
  missingSql: tr(
    "sqlFile の参照先がありません。",
    "The sqlFile target is missing.",
  ),
  outsideSearchRoot: tr(
    "検索ディレクトリーの外を参照しています。",
    "The path is outside the search directory.",
  ),
  unsafePath: tr(
    "リンク、サブモジュール、外部 URI は読み込めません。",
    "Links, submodules, and external URIs are unsupported.",
  ),
  unreadable: tr(
    "ファイルを読み込めません。UTF-8 とパスを確認してください。",
    "Could not read the file. Check the path and UTF-8 encoding.",
  ),
  syntax: tr(
    "changelog を読み取れません。構文と対応する XML・YAML の形式を確認してください。",
    "Could not parse the changelog. Check the syntax and supported XML or YAML format.",
  ),
  unsupported: tr(
    "この形式または宣言には対応していません。",
    "This format or declaration is unsupported.",
  ),
  includeAll: tr(
    "includeAll の参照先は追跡できません。",
    "includeAll targets cannot be followed.",
  ),
  variable: tr(
    "プロパティの変数展開には対応していません。",
    "Property substitution is unsupported.",
  ),
  duplicate: tr(
    "同じ識別子を持つ changeset が複数あります。",
    "Multiple changesets have the same identity.",
  ),
  cycle: tr(
    "include の参照が循環しています。",
    "The include references form a cycle.",
  ),
  limit: tr(
    "読み込める容量、件数、または深さの上限を超えました。",
    "The input exceeds the size, count, or nesting limit.",
  ),
};

const statusLabels = {
  added: tr("追加", "Added"),
  changed: tr("変更", "Changed"),
  removed: tr("削除", "Removed"),
  reordered: tr("並べ替え", "Reordered"),
};

function LiquibaseChanges({
  result: { changes, issues, complete, preconditionsChanged },
  open,
}: {
  result: Extract<LiquibaseResult, { kind: "compared" }>;
  open: (location: LiquibaseLocation, baseline: boolean) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      {issues.length > 0 && (
        <section
          aria-label={tr("比較できなかった箇所", "Unresolved input")}
          className="grid min-w-0 gap-1 rounded border border-amber-900 p-2"
        >
          {!complete && (
            <p role="alert" className="m-0 text-amber-200">
              {tr(
                "比較できない箇所があります。全体の変更と順序は確定できません。",
                "Some inputs could not be compared. The full changes and order are unknown.",
              )}
            </p>
          )}
          <ul className="m-0 grid max-h-[22vh] list-none gap-1 overflow-auto p-0">
            {issues.map(
              ({ kind, path, line, side, referenced, identity }, index) => (
                <li
                  key={`${side}:${path}:${line}:${kind}:${index}`}
                  className="text-xs wrap-anywhere"
                >
                  <code>
                    {side === "base" ? baselineLabel : worktreeLabel} {path}
                    {line && `:${line}`}
                    {referenced && ` → ${referenced}`}
                  </code>
                  {" · "}
                  {issueLabels[kind]}
                  {identity && (
                    <>
                      {" "}
                      <code>
                        {identity.logicalPath}::{identity.id}::{identity.author}
                      </code>
                    </>
                  )}
                </li>
              ),
            )}
          </ul>
        </section>
      )}
      {preconditionsChanged && (
        <output>
          {tr(
            "changelog 全体の前提条件が変わりました。",
            "Changelog preconditions changed.",
          )}
        </output>
      )}
      {changes.length > 0 ? (
        <section
          aria-label={tr("changeset の差分", "Changeset differences")}
          className="grid min-w-0 gap-2"
        >
          <output>
            {tr(
              `changeset の差分 ${changes.length} 件`,
              `${changes.length} changeset differences`,
            )}
          </output>
          <ul className="m-0 grid max-h-[40vh] list-none gap-2 overflow-auto p-0">
            {changes.map(
              ({
                id,
                author,
                logicalPath,
                status,
                reordered,
                before,
                after,
              }) => (
                <li
                  key={JSON.stringify([logicalPath, id, author])}
                  className="min-w-0 rounded border border-grove-line bg-[#141a17] p-2 wrap-anywhere"
                >
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <strong>
                      {statusLabels[status]}
                      {reordered && ` · ${statusLabels.reordered}`}
                    </strong>
                    <code>
                      {logicalPath}::{id}::{author}
                    </code>
                  </div>
                  <div className="flex flex-wrap gap-1 text-xs">
                    {before && (
                      <button
                        type="button"
                        className={declarationLink}
                        onClick={() => open(before, true)}
                      >
                        {baselineLabel}{" "}
                        <code>
                          {before.path}:{before.line}
                        </code>
                      </button>
                    )}
                    {after && (
                      <button
                        type="button"
                        className={declarationLink}
                        onClick={() => open(after, false)}
                      >
                        {worktreeLabel}{" "}
                        <code>
                          {after.path}:{after.line}
                        </code>
                      </button>
                    )}
                  </div>
                </li>
              ),
            )}
          </ul>
        </section>
      ) : (
        complete &&
        !preconditionsChanged && (
          <output>
            {tr(
              "changeset の宣言と順序に差分はありません。",
              "Changeset declarations and their order are unchanged.",
            )}
          </output>
        )
      )}
    </div>
  );
}
