import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  Declaration,
  DeclarationChange,
  ReviewIssue,
  SpringModulithResult,
  SpringModulithSelection,
  SpringModulithSource,
} from "../../../src/modules/modulith/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { displayDiffPath } from "./diffPathLabel.ts";

const title = tr(
  "Spring Modulith の境界宣言",
  "Spring Modulith boundary declarations",
);
const compareLabel = tr("宣言を比較", "Compare declarations");
const baseline = tr("比較元", "Baseline");

type Props = {
  session: string;
  base: string;
  target: string;
  worktree: boolean;
};
type Source = SpringModulithSelection & { line: number; label: string };
const errors = {
  busy: tr(
    "前の比較が終わってから再試行してください。",
    "Wait for the previous comparison to finish and try again.",
  ),
  cancelled: tr("比較を中止しました。", "Comparison cancelled."),
  jdk: tr(
    "JDK 17 以降の java を PATH に追加してください。",
    "Add java from JDK 17 or later to PATH.",
  ),
  limit: tr(
    "比較するファイルが上限を超えました。差分が小さい版を選んでください。",
    "The comparison exceeds the source limit. Choose revisions with fewer changes.",
  ),
  replacements: tr(
    "Git の置換参照があるため、レビューと同じ版を照合できません。",
    "Git replace refs prevent Grove from verifying the versions shown in review.",
  ),
  unavailable: tr(
    "宣言を比較できませんでした。変更を再読み込みして再試行してください。",
    "Could not compare declarations. Refresh changes and try again.",
  ),
};
const issues = {
  syntax: tr("Java の構文を読み取れません", "Could not parse Java syntax"),
  unresolved: tr("宣言を確定できません", "Could not resolve the declaration"),
  input: tr("ファイルを読み取れません", "Could not read the file"),
  limit: tr(
    "ファイルの大きさが上限を超えています",
    "File exceeds the size limit",
  ),
};

export function SpringModulithReview(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="shrink-0"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        Modulith
      </button>
      {open && <ComparisonDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function ComparisonDialog({
  session,
  base,
  target,
  worktree,
  close,
}: Props & { close: () => void }) {
  const [viewed, setViewed] = useState({ base, target, worktree });
  const targetLabel = viewed.worktree
    ? tr("作業ツリー", "Worktree")
    : tr("比較先", "Target");
  const versionChanged =
    viewed.base !== base ||
    viewed.target !== target ||
    viewed.worktree !== worktree;
  const pending = useRef<string | undefined>(undefined);
  const [report, setReport] = useState<SpringModulithResult | "loading">();
  const [source, setSource] = useState<{ selection: Source; token: number }>();
  const token = useRef(0);

  useEffect(
    () => () => {
      const requestId = pending.current;
      pending.current = undefined;
      if (requestId)
        void call("cancelSpringModulith", session, requestId).catch(() => {});
    },
    [session],
  );

  async function compare() {
    if (pending.current !== undefined) return;
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setViewed({ base, target, worktree });
    setReport("loading");
    setSource(undefined);
    const result = await call(
      "compareSpringModulith",
      session,
      { base, target },
      requestId,
    ).catch((): SpringModulithResult => ({ kind: "unavailable" }));
    if (pending.current !== requestId) return;
    pending.current = undefined;
    setReport(result);
  }

  function select(
    change: DeclarationChange,
    declaration: Declaration,
    old: boolean,
  ) {
    const { start, end, version, line } = declaration;
    setSource({
      token: ++token.current,
      selection: {
        revision: old ? viewed.base : viewed.target,
        label: old ? baseline : targetLabel,
        path: change.path,
        start,
        end,
        line,
        version,
        worktree: !old && viewed.worktree,
      },
    });
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid max-h-[88vh] w-[min(800px,94vw)] min-w-0 gap-3 overflow-auto text-sm">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <strong>{title}</strong>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <p className="m-0 wrap-anywhere">
          {baseline} <code title={viewed.base}>{viewed.base.slice(0, 12)}</code>
          {" → "}
          {targetLabel}{" "}
          <code title={viewed.target}>{viewed.target.slice(0, 12)}</code>
        </p>
        {versionChanged && (
          <output className="m-0 text-amber-200">
            {tr(
              "レビューの版が更新されました。更新後の版を見るには宣言を比較し直してください。",
              "The review versions changed. Compare declarations again to see the updated versions.",
            )}
          </output>
        )}
        <p className="m-0 text-grove-dim">
          {tr(
            "Java の package-info.java の宣言を比べます。実際の依存関係には ApplicationModules.verify() を使ってください。",
            "Compare declarations in Java package-info.java files. Use ApplicationModules.verify() to verify actual dependencies.",
          )}
        </p>
        <button
          type="button"
          className="primary justify-self-start"
          disabled={report === "loading"}
          onClick={() => void compare()}
        >
          {compareLabel}
        </button>
        {report === "loading" && (
          <output>
            {tr("境界宣言を比較中…", "Comparing boundary declarations…")}
          </output>
        )}
        {report &&
          report !== "loading" &&
          (report.kind === "compared" ? (
            <>
              <ChangeList
                changes={report.changes}
                targetLabel={targetLabel}
                select={select}
              />
              <IssueList issues={report.issues} targetLabel={targetLabel} />
            </>
          ) : (
            <p role="alert">{errors[report.kind]}</p>
          ))}
        {source && (
          <DeclarationSource
            key={source.token}
            session={session}
            source={source.selection}
          />
        )}
      </section>
    </Modal>
  );
}

function ChangeList({
  changes,
  targetLabel,
  select,
}: {
  changes: DeclarationChange[];
  targetLabel: string;
  select: (
    change: DeclarationChange,
    declaration: Declaration,
    old: boolean,
  ) => void;
}) {
  if (!changes.length)
    return (
      <output>
        {tr(
          "確認できた宣言に差分はありません。",
          "No differences in the declarations that could be read.",
        )}
      </output>
    );
  return (
    <ul
      aria-label={tr("境界宣言の差分", "Boundary declaration changes")}
      className="m-0 grid max-h-[40vh] min-w-0 list-none gap-2 overflow-auto p-0"
    >
      {changes.map((change) => {
        const { path, kind, before, after } = change;
        const pathLabel = displayDiffPath(path);
        return (
          <li
            key={JSON.stringify([path, kind])}
            className="grid min-w-0 gap-2 rounded border border-grove-line bg-[#141a17] p-2 wrap-anywhere"
          >
            <div className="flex flex-wrap items-baseline gap-x-2">
              <strong>
                {before && after
                  ? tr("変更", "Changed")
                  : before
                    ? tr("削除", "Removed")
                    : tr("追加", "Added")}
              </strong>
              <code>
                {kind === "applicationModule"
                  ? "@ApplicationModule"
                  : "@NamedInterface"}
              </code>
              <code className="text-xs text-grove-dim">{pathLabel}</code>
            </div>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              <DeclarationSide
                declaration={before}
                peer={after}
                pathLabel={pathLabel}
                label={baseline}
                open={before ? () => select(change, before, true) : undefined}
              />
              <DeclarationSide
                declaration={after}
                peer={before}
                pathLabel={pathLabel}
                label={targetLabel}
                open={after ? () => select(change, after, false) : undefined}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function declarationFields({ annotation, packageName }: Declaration) {
  const fields: { name: string; value: string | null; label?: string }[] = [
    { name: "package", value: packageName },
  ];
  if (annotation.kind === "namedInterface") {
    fields.push({
      name: tr("名前", "Names"),
      value: JSON.stringify(annotation.names),
    });
  } else {
    const { id, type, allowedDependencies } = annotation;
    fields.push(
      {
        name: "id",
        value: id,
        label: id === null ? tr("既定の ID", "Default ID") : undefined,
      },
      { name: "type", value: type },
      {
        name: "allowedDependencies",
        value:
          allowedDependencies === null
            ? null
            : JSON.stringify(allowedDependencies),
        label:
          allowedDependencies === null
            ? tr("この宣言での制限なし", "No limit from this declaration")
            : allowedDependencies.length === 0
              ? tr(
                  "空の配列（他モジュールへの許可なし）",
                  "Empty array (no other modules allowed by this declaration)",
                )
              : undefined,
      },
    );
  }
  return fields;
}

function DeclarationSide({
  declaration,
  peer,
  pathLabel,
  label,
  open,
}: {
  declaration: Declaration | null;
  peer: Declaration | null;
  pathLabel: string;
  label: string;
  open?: () => void;
}) {
  if (!declaration)
    return (
      <div className="min-w-0 border-l border-grove-line pl-2 text-xs text-grove-dim">
        {label} · {tr("宣言なし", "No declaration")}
      </div>
    );

  const peerFields = peer && declarationFields(peer);
  return (
    <div className="min-w-0 space-y-1 border-l border-grove-line pl-2">
      <button
        type="button"
        className="text-left text-emerald-200 underline underline-offset-2 wrap-anywhere"
        aria-label={`${label} · ${pathLabel}:${declaration.line}`}
        onClick={open}
      >
        {label} · {tr(`${declaration.line} 行`, `line ${declaration.line}`)}
      </button>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs">
        {declarationFields(declaration).map(
          ({ name, value, label: valueLabel }, index) => {
            const changed = peerFields && peerFields[index].value !== value;
            return (
              <Fragment key={name}>
                <dt className="text-grove-dim">{name}</dt>
                <dd className="m-0">
                  <span
                    className={
                      changed
                        ? "rounded bg-amber-500/10 px-0.5 font-medium text-amber-100"
                        : undefined
                    }
                  >
                    {valueLabel ?? <code>{value}</code>}
                  </span>
                </dd>
              </Fragment>
            );
          },
        )}
      </dl>
    </div>
  );
}

function IssueList({
  issues: entries,
  targetLabel,
}: {
  issues: ReviewIssue[];
  targetLabel: string;
}) {
  if (!entries.length) return null;
  return (
    <section
      aria-label={tr(
        "判定できなかったファイル",
        "Files that could not be compared",
      )}
      className="grid min-w-0 gap-1 text-amber-200"
    >
      <strong>
        {tr("判定できなかったファイル", "Files that could not be compared")}
      </strong>
      <ul className="m-0 max-h-[20vh] overflow-auto pl-5 text-xs wrap-anywhere">
        {entries.map(({ path, side, reason, escapedPath }) => (
          <li key={JSON.stringify([path, side, escapedPath])}>
            {side === "base" ? baseline : targetLabel} ·{" "}
            <code className="whitespace-pre-wrap">
              {escapedPath ? path : displayDiffPath(path)}
            </code>
            {escapedPath && tr("（エスケープしたパス）", " (escaped path)")} ·{" "}
            {issues[reason]}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DeclarationSource({
  session,
  source,
}: {
  session: string;
  source: Source;
}) {
  const panel = useRef<HTMLElement>(null);
  const [result, setResult] = useState<SpringModulithSource>();
  const [snapshot, setSnapshot] = useState(false);
  const { path, line, label, revision } = source;

  useEffect(() => {
    let active = true;
    const { revision, path, start, end, version, worktree } = source;
    void call("springModulithSource", session, {
      revision,
      path,
      start,
      end,
      version,
      worktree: worktree && !snapshot,
    }).then(
      (response) => {
        if (active) setResult(response);
      },
      () => {
        if (active) setResult({ kind: "unavailable" });
      },
    );
    return () => {
      active = false;
    };
  }, [session, source, snapshot]);

  useLayoutEffect(() => {
    panel.current?.focus();
  }, [snapshot]);

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={tr("宣言のソース", "Declaration source")}
      className="grid min-w-0 gap-1 rounded border border-grove-line p-2 text-xs"
    >
      <p className="m-0 wrap-anywhere">
        {snapshot ? tr("比較時の Git 版", "Compared Git snapshot") : label} ·{" "}
        <code>
          {displayDiffPath(path)}:
          {result?.kind === "source" ? result.line : line}
        </code>{" "}
        · <code>{revision}</code>
      </p>
      {!result ? (
        <output>{tr("宣言を読み込み中…", "Loading declaration…")}</output>
      ) : result.kind === "source" ? (
        <pre className="m-0 max-h-[22vh] overflow-auto rounded bg-[#101412] p-2">
          <code>{result.declaration}</code>
        </pre>
      ) : (
        <div className="grid gap-2">
          <p role="alert" className="m-0">
            {result.kind === "stale"
              ? tr(
                  "作業ツリーのファイルが変わりました。または Git による本文の変換が適用されています。作業ツリーを確認するには、変更を再読み込みして比較し直してください。",
                  "The worktree file changed or Git transformed its text. To check the worktree, refresh changes and compare again.",
                )
              : result.kind === "replacements"
                ? errors.replacements
                : tr(
                    "この版の宣言を照合できませんでした。比較し直してください。",
                    "Could not verify the declaration in this revision. Compare again.",
                  )}
          </p>
          {result.kind === "stale" && (
            <button
              type="button"
              className="justify-self-start text-emerald-200 underline underline-offset-2"
              onClick={() => {
                setResult(undefined);
                setSnapshot(true);
              }}
            >
              {tr("比較時の Git 版を開く", "Open compared Git snapshot")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
