import { useEffect, useId, useState } from "react";
import type {
  LocalWorkItem,
  LocalWorkItemLink,
} from "../../../src/modules/localWorkItems/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { fileChangeLabel } from "./diffPathLabel.ts";
import type {
  DisplayedWorkItemDiff,
  WorkItemAction,
} from "./localWorkItemAction.ts";
import { ReadOnlyReviewDiff } from "./ReadOnlyReviewDiff.tsx";

const shortRevisionLength = 12;
const actionClass =
  "inline-flex min-w-0 items-center gap-2 rounded border border-grove-line px-3 py-1.5";
const diffUnavailable = tr(
  "記録した差分を表示できません。Git オブジェクトがローカルにあるか、ファイルをテキストで開けるか確認してください。",
  "Could not display the saved diff. Check that its Git objects are local and the file can be opened as text.",
);

export function LocalWorkItemDetails({
  session,
  item,
  selection,
  pending,
  save,
}: {
  session: string;
  item: LocalWorkItem;
  selection?: DisplayedWorkItemDiff;
  pending: boolean;
  save: (action: WorkItemAction) => Promise<void>;
}) {
  const savedDiffsId = useId();
  const [diffId, setDiffId] = useState<string>();
  const link = item.links.find(({ id }) => id === diffId);
  const alreadyLinked =
    selection &&
    item.links.some(
      (diff) =>
        diff.target === selection.target &&
        (diff.base === selection.base || diff.sourceBase === selection.base) &&
        diff.path === selection.path &&
        diff.oldPath === selection.oldPath &&
        diff.status === selection.status,
    );
  return (
    <div className="min-w-0 space-y-3 border-t border-grove-line pt-3 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="!m-0 min-w-0 flex-1 wrap-anywhere text-sm">
          {item.title}
        </h3>
        <button
          type="button"
          className={actionClass}
          disabled={pending}
          onClick={() =>
            void save({
              kind: "status",
              operationId: crypto.randomUUID(),
              itemId: item.id,
              done: !item.done,
              statusVersion: item.statusVersion,
            })
          }
        >
          {item.done ? tr("再開する", "Reopen") : tr("完了にする", "Mark done")}
        </button>
      </div>
      {!item.done && selection && (
        <button
          type="button"
          title={fileChangeLabel(selection)}
          className={actionClass + " whitespace-normal text-left"}
          disabled={pending || alreadyLinked}
          onClick={() =>
            void save({
              kind: "link",
              operationId: crypto.randomUUID(),
              itemId: item.id,
              link: { id: crypto.randomUUID(), selection },
            })
          }
        >
          {alreadyLinked
            ? tr("表示中の差分を記録済み", "Displayed diff is saved")
            : tr("表示中の差分を追加", "Add displayed diff")}
        </button>
      )}
      <h4 id={savedDiffsId} className="text-xs font-medium text-grove-dim">
        {tr("記録した差分", "Saved diffs")}
      </h4>
      {item.links.length ? (
        <ul
          aria-labelledby={savedDiffsId}
          className="m-0 grid min-w-0 list-none gap-1.5 p-0"
        >
          {item.links.map((file) => (
            <li className="min-w-0" key={file.id}>
              <button
                type="button"
                aria-pressed={file.id === diffId}
                onClick={() => setDiffId(file.id)}
                className={`${actionClass} flex w-full flex-wrap justify-between whitespace-normal text-left ${file.id === diffId ? "selected" : ""}`}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {fileChangeLabel(file)}
                </span>
                <code
                  className="max-w-full shrink-0 wrap-anywhere text-xs text-grove-dim"
                  title={`${file.base} → ${file.target}`}
                >
                  {file.base.slice(0, shortRevisionLength)} →{" "}
                  {file.target.slice(0, shortRevisionLength)}
                </code>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>{tr("記録した差分はありません。", "No saved diffs.")}</p>
      )}
      {link && (
        <SavedDiff
          key={link.id}
          session={session}
          itemId={item.id}
          link={link}
        />
      )}
    </div>
  );
}

function SavedDiff({
  session,
  itemId,
  link,
}: {
  session: string;
  itemId: string;
  link: LocalWorkItemLink;
}) {
  const [retry, setRetry] = useState(0);
  const [diff, setDiff] =
    useState<Awaited<ReturnType<typeof call<"localWorkItemDiff">>>>();
  useEffect(() => {
    let live = true;
    void call("localWorkItemDiff", session, itemId, link.id).then(
      (result) => {
        if (live) setDiff(result);
      },
      () => {
        if (live) setDiff({ kind: "unavailable" });
      },
    );
    return () => {
      live = false;
    };
  }, [session, itemId, link.id, retry]);
  if (!diff)
    return <output>{tr("差分を読み込み中…", "Loading the diff…")}</output>;
  if (diff.kind === "unavailable")
    return (
      <div className="grid gap-2">
        <div role="alert">{diffUnavailable}</div>
        <button
          type="button"
          className={actionClass + " justify-self-start"}
          onClick={() => {
            setDiff(undefined);
            setRetry((attempt) => attempt + 1);
          }}
        >
          {tr("差分を再取得", "Reload diff")}
        </button>
      </div>
    );
  return (
    <ReadOnlyReviewDiff
      file={link}
      before={diff.before}
      after={diff.after}
      label={tr("記録したファイルの差分", "Saved file diff")}
      revisionKey={JSON.stringify([session, itemId, link.id])}
    />
  );
}
