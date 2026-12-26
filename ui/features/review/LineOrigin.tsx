import { useEffect, useState } from "react";
import type { LineOriginSelection } from "../../../src/modules/review/lineOrigin.ts";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "../editor/editorStyles.ts";

type OriginResult = Awaited<ReturnType<typeof call<"lineOrigin">>>;
type OriginPatch = Awaited<ReturnType<typeof call<"commitOriginPatch">>>;
type PatchState = OriginPatch | "loading" | "failed" | undefined;

export const originLabel = tr("行の由来", "Line origin");

const absentOriginMessages = {
  snapshot: tr(
    "この版のコミット履歴は分かりません。",
    "This snapshot has no recorded commit history.",
  ),
  unavailable: tr(
    "この行を比較した版と照合できませんでした。変更を再読み込みして、もう一度行を選んでください。",
    "Could not verify the selected line. Refresh the comparison and select the line again.",
  ),
  uncommitted: tr(
    "この行には未コミットの変更が含まれています。",
    "This line contains an uncommitted change.",
  ),
  replacements: tr(
    "Git の置換参照があるため、表示した行の由来を確認できません。",
    "Git replace refs prevent verification of the selected line's origin.",
  ),
  shallow: tr(
    "浅いクローンの履歴が途切れているため、この行の由来を確認できません。",
    "The history available in this shallow clone ends before the origin of this line can be verified.",
  ),
};
const commitDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function LineOrigin({
  session,
  selection,
  close,
}: {
  session: string;
  selection: LineOriginSelection;
  close: () => void;
}) {
  const [origin, setOrigin] = useState<OriginResult | "failed">();
  useEffect(() => {
    let current = true;
    void call("lineOrigin", session, selection).then(
      (result) => {
        if (current) setOrigin(result);
      },
      () => {
        if (current) setOrigin("failed");
      },
    );
    return () => {
      current = false;
    };
  }, [session, selection]);

  const before = selection.side === "old";
  return (
    <section className={editorPanel + " order-last"} aria-label={originLabel}>
      <header className="flex flex-wrap items-start justify-between gap-1">
        <p className="m-0 min-w-0">
          {before ? tr("変更前", "Before") : tr("変更後", "After")}{" "}
          <code>
            {before ? selection.oldPath : selection.path}:{selection.line}
          </code>
        </p>
        <button type="button" className={editorAction} onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </header>
      <OriginDetails session={session} origin={origin} />
    </section>
  );
}

function OriginDetails({
  session,
  origin,
}: {
  session: string;
  origin: OriginResult | "failed" | undefined;
}) {
  if (origin === "failed")
    return (
      <p role="alert">
        {tr("行の由来を読み込めませんでした。", "Could not look up this line.")}
      </p>
    );
  if (!origin)
    return <output>{tr("履歴を調べています…", "Looking up history…")}</output>;
  if (origin.kind !== "commit")
    return <output>{absentOriginMessages[origin.kind]}</output>;

  return (
    <>
      <output className="grid gap-1">
        <strong className="text-[#dfe9e3]">
          {origin.subject || tr("件名なし", "No subject")}
        </strong>
        <span className="flex flex-wrap gap-x-2">
          {origin.author && <span>{origin.author}</span>}
          {origin.authoredAt !== undefined && (
            <time dateTime={new Date(origin.authoredAt).toISOString()}>
              {commitDate.format(origin.authoredAt)}
            </time>
          )}
        </span>
        <span className="flex flex-wrap gap-x-3">
          <code>{origin.commit}</code>
          <code className="whitespace-pre-wrap">
            {origin.path}:{origin.line}
          </code>
        </span>
      </output>
      <CommitPatch session={session} commit={origin.commit} />
    </>
  );
}

function CommitPatch({ session, commit }: { session: string; commit: string }) {
  const [expanded, setExpanded] = useState(false);
  const [patch, setPatch] = useState<PatchState>();

  function togglePatch() {
    setExpanded(!expanded);
    if (expanded || (patch && patch !== "failed")) return;
    setPatch("loading");
    void call("commitOriginPatch", session, commit).then(setPatch, () =>
      setPatch("failed"),
    );
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        onClick={togglePatch}
        aria-expanded={expanded}
      >
        {expanded
          ? tr("コミットの差分を隠す", "Hide commit diff")
          : tr("コミットの差分を表示", "Show commit diff")}
      </button>
      {expanded && <PatchContents patch={patch} />}
    </>
  );
}

function PatchContents({ patch }: { patch: PatchState }) {
  if (patch === "failed")
    return (
      <p role="alert">
        {tr(
          "コミットの差分を読み込めませんでした。",
          "Could not load the commit diff.",
        )}
      </p>
    );
  if (!patch || patch === "loading")
    return <output>{tr("差分を読み込んでいます…", "Loading diff…")}</output>;
  if (!patch.text)
    return (
      <output>
        {tr("コミットに差分がありません。", "This commit has no changes.")}
      </output>
    );
  return (
    <>
      {patch.parent && (
        <div>
          {tr("最初の親", "First parent")} <code>{patch.parent}</code>
        </div>
      )}
      {patch.truncated && (
        <p>
          {tr(
            "大きい差分のため先頭だけを表示しています。",
            "Showing the beginning of this large diff.",
          )}
        </p>
      )}
      <pre
        className="m-0 overflow-x-auto rounded border border-solid border-grove-line bg-[#101412] p-2 leading-[1.45]"
        aria-label={tr("コミットの差分", "Commit diff")}
      >
        {patch.text}
      </pre>
    </>
  );
}
