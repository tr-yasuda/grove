import { lazy, Suspense, useEffect, useState } from "react";
import type { StashGroup } from "../../../src/modules/git/stash.ts";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { checkpointTextFormat } from "../editor/checkpointTextFormat.ts";
import { displayDiffPath } from "./diffPathLabel.ts";
import { UnsupportedPaths } from "./UnsupportedPaths.tsx";

const DiffReview = lazy(async () => {
  try {
    if (!english) await import("monaco-editor/nls/lang/ja.js");
    return { default: (await import("./DiffReview.tsx")).DiffReview };
  } catch {
    return { default: UnavailableDiff };
  }
});

function UnavailableDiff() {
  return (
    <p role="alert">
      {tr(
        "差分表示を読み込めませんでした。作業を保存してから Grove を再起動してください。",
        "Could not load the diff viewer. Save your work and restart Grove.",
      )}
    </p>
  );
}

type StashList = Awaited<ReturnType<typeof call<"gitStashList">>>;
type StashChanges = NonNullable<
  Awaited<ReturnType<typeof call<"gitStashChanges">>>
>;
type StashChange = StashChanges[StashGroup][number];
type StashFile = Awaited<ReturnType<typeof call<"gitStashFile">>>;

const title = "Git stash";
const missingStash = tr(
  "選んだ stash は一覧から削除されました。一覧を更新して選び直してください。",
  "The selected stash was removed. Refresh the list and choose a stash.",
);
const stashDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});
const groups = [
  {
    id: "staged",
    label: tr("ステージ済み", "Staged"),
    comparison: tr(
      "保存時の HEAD → インデックス",
      "HEAD at stash creation → Index",
    ),
  },
  {
    id: "unstaged",
    label: tr("未ステージ", "Unstaged"),
    comparison: tr("インデックス → stash 本体", "Index → Stashed worktree"),
  },
  {
    id: "untracked",
    label: tr("未追跡", "Untracked"),
    comparison: tr("未追跡ファイルの追加", "Added untracked files"),
  },
] as const;
const fileStatuses = new Map([
  ["A", tr("追加", "Added")],
  ["D", tr("削除", "Deleted")],
  ["R", tr("改名", "Renamed")],
  ["C", tr("コピー", "Copied")],
  ["M", tr("変更", "Modified")],
  ["T", tr("種類変更", "Type changed")],
]);

export function GitStash({ session }: { session: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setVisible(true)}>
        {title}
      </button>
      {visible && (
        <StashDialog session={session} close={() => setVisible(false)} />
      )}
    </>
  );
}

function StashDialog({
  session,
  close,
}: {
  session: string;
  close: () => void;
}) {
  const [listing, setListing] = useState<{
    status: "loading" | "ready" | "failed";
    entries: StashList;
    version: number;
  }>({ status: "loading", entries: [], version: 0 });
  const [selection, setSelection] = useState<StashList[number]>();
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let current = true;
    void call("gitStashList", session).then(
      (entries) => {
        if (current)
          setListing({ status: "ready", entries, version: generation });
      },
      () => {
        if (current)
          setListing({ status: "failed", entries: [], version: generation });
      },
    );
    return () => {
      current = false;
    };
  }, [session, generation]);

  const selected =
    listing.entries.find(
      ({ oid, selector }) =>
        oid === selection?.oid && selector === selection.selector,
    ) ?? listing.entries.find(({ oid }) => oid === selection?.oid);
  const time = selected ? Date.parse(selected.createdAt) : NaN;
  const selectionMissing = listing.status === "ready" && selection && !selected;
  function reload() {
    setListing({ ...listing, status: "loading" });
    setGeneration((previous) => previous + 1);
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(940px,94vw)] min-w-0 gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong className="mr-auto">{title}</strong>
          <button
            type="button"
            disabled={listing.status === "loading"}
            onClick={reload}
          >
            {tr("一覧を更新", "Refresh list")}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <label className="grid min-w-0 gap-1">
          <span>stash</span>
          <select
            className="w-full min-w-0 max-w-full"
            title={selected?.subject}
            value={selected?.selector ?? ""}
            disabled={listing.status !== "ready" || !listing.entries.length}
            onChange={(event) =>
              setSelection(
                listing.entries.find(
                  ({ selector }) => selector === event.currentTarget.value,
                ),
              )
            }
          >
            <option value="" disabled>
              {tr("stash を選択", "Select a stash")}
            </option>
            {listing.entries.map(({ selector, subject }) => (
              <option value={selector} key={selector}>
                {selector} · {subject}
              </option>
            ))}
          </select>
        </label>
        {listing.status === "loading" && (
          <output>{tr("stash 一覧を読み込み中…", "Loading stashes…")}</output>
        )}
        {listing.status === "failed" && (
          <p role="alert">
            {tr(
              "stash 一覧を読み込めませんでした。一覧を更新して再試行してください。",
              "Could not load the stashes. Refresh the list to try again.",
            )}
          </p>
        )}
        {selectionMissing && <p role="alert">{missingStash}</p>}
        {listing.status === "ready" &&
          !selectionMissing &&
          !listing.entries.length && (
            <output>
              {tr(
                "このリポジトリに stash はありません。",
                "This repository has no stashes.",
              )}
            </output>
          )}
        {selected && (
          <>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-grove-dim">
              <code className="wrap-anywhere">{selected.oid}</code>
              {Number.isFinite(time) && (
                <time dateTime={selected.createdAt}>
                  {stashDate.format(time)}
                </time>
              )}
            </div>
            <StashDetails
              key={selected.oid}
              session={session}
              oid={selected.oid}
              version={listing.status === "ready" ? listing.version : undefined}
            />
          </>
        )}
      </section>
    </Modal>
  );
}

type StashView = { session: string; oid: string; request: string };

function StashDetails({
  session,
  oid,
  version,
}: Omit<StashView, "request"> & { version?: number }) {
  const [view, setView] = useState<{
    version: number;
    request: string;
    changes: StashChanges | null | "failed";
  }>();
  const [group, setGroup] = useState<StashGroup>();
  const [path, setPath] = useState<string>();
  useEffect(() => {
    if (version === undefined) return;
    let current = true;
    const request = crypto.randomUUID();
    void call("gitStashChanges", session, oid, request).then(
      (changes) => {
        if (current) setView({ version, request, changes });
      },
      () => {
        if (current) setView({ version, request, changes: "failed" });
      },
    );
    return () => {
      current = false;
      void call("gitStashCancel", session, request).catch(() => {});
    };
  }, [session, oid, version]);

  if (version === undefined) return null;
  if (!view || view.version !== version)
    return <output>{tr("変更一覧を読み込み中…", "Loading changes…")}</output>;
  const { changes, request } = view;
  if (changes === "failed")
    return (
      <p role="alert">
        {tr(
          "stash の変更一覧を読み込めませんでした。一覧を更新して再試行してください。",
          "Could not load the changes. Refresh the list to try again.",
        )}
      </p>
    );
  if (changes === null) return <p role="alert">{missingStash}</p>;

  const active =
    groups.find(({ id }) => id === group) ??
    groups.find(({ id }) => changes[id].length > 0) ??
    groups[0];
  return (
    <>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">{tr("変更の区分", "Change groups")}</legend>
        <div className="flex flex-wrap gap-1">
          {groups.map(({ id, label }) => (
            <button
              type="button"
              key={id}
              className={id === active.id ? "selected" : ""}
              aria-pressed={id === active.id}
              onClick={() => {
                if (id === active.id) return;
                setGroup(id);
                setPath(undefined);
              }}
            >
              {label} ({changes[id].length})
            </button>
          ))}
        </div>
      </fieldset>
      <small>{active.comparison}</small>
      <StashFiles
        key={active.id}
        session={session}
        oid={oid}
        request={request}
        group={active.id}
        changes={changes[active.id]}
        path={path}
        select={setPath}
      />
    </>
  );
}

function changeLabel(change: StashChange) {
  const path = displayDiffPath(change.path);
  const name =
    change.path === change.oldPath
      ? path
      : `${displayDiffPath(change.oldPath)} → ${path}`;
  return `${fileStatuses.get(change.status) ?? change.status} · ${name}`;
}

function StashFiles({
  session,
  oid,
  request,
  group,
  changes,
  path,
  select,
}: StashView & {
  group: StashGroup;
  changes: StashChange[];
  path?: string;
  select: (path: string) => void;
}) {
  const files = changes.filter((entry) => !entry.unsupportedLabel);
  const selected = files.find((entry) => path === entry.path) ?? files[0];
  const unsupported = changes.flatMap((entry) =>
    entry.unsupportedLabel ? [entry.unsupportedLabel] : [],
  );

  return (
    <>
      <UnsupportedPaths paths={unsupported} />
      {!changes.length && (
        <output>
          {tr("この区分に変更はありません。", "No changes in this group.")}
        </output>
      )}
      {selected && (
        <>
          <label className="grid min-w-0 gap-1">
            <span>{tr("ファイル", "File")}</span>
            <select
              className="w-full min-w-0 max-w-full"
              title={changeLabel(selected)}
              value={selected.path}
              onChange={(event) => select(event.currentTarget.value)}
            >
              {files.map((change) => (
                <option key={change.path} value={change.path}>
                  {changeLabel(change)}
                </option>
              ))}
            </select>
          </label>
          <StashFilePreview
            key={selected.path}
            session={session}
            oid={oid}
            request={request}
            group={group}
            file={selected}
          />
        </>
      )}
    </>
  );
}

function StashFilePreview({
  session,
  oid,
  request,
  group,
  file,
}: StashView & {
  group: StashGroup;
  file: StashChange;
}) {
  const [preview, setPreview] = useState<StashFile | "failed">();
  useEffect(() => {
    let current = true;
    void call("gitStashFile", session, oid, group, file.path, request).then(
      (result) => {
        if (current) setPreview(result);
      },
      () => {
        if (current) setPreview("failed");
      },
    );
    return () => {
      current = false;
    };
  }, [session, oid, group, file.path, request]);

  if (preview === "failed")
    return (
      <p role="alert">
        {tr(
          "差分を表示できませんでした。本文を読めるのは UTF-8 で各版が 8 MiB 以下の場合です。",
          "Could not show the diff. Text previews support UTF-8 files up to 8 MiB per version.",
        )}
      </p>
    );
  if (preview === null) return <p role="alert">{missingStash}</p>;
  const loading = (
    <output>{tr("差分を読み込み中…", "Loading the diff…")}</output>
  );
  if (!preview) return loading;

  return (
    <>
      {file.status !== "A" && file.status !== "D" && (
        <StashTextFormat {...preview} />
      )}
      <section
        aria-label={tr("stash の差分", "Stash diff")}
        className="flex h-[min(42vh,420px)] min-h-36 min-w-0 flex-col overflow-hidden rounded border border-grove-line"
      >
        <Suspense fallback={loading}>
          <DiffReview
            before={preview.before}
            after={preview.after}
            modeChange={file.modeChange}
            path={file.path}
            revisionKey={JSON.stringify([oid, group, file.path])}
            split={false}
          />
        </Suspense>
      </section>
    </>
  );
}

function formatLabel({ bom, ending }: ReturnType<typeof checkpointTextFormat>) {
  const endings =
    ending === "mixed"
      ? tr("改行が混在", "mixed endings")
      : (ending ?? tr("改行なし", "no line endings"));
  return `${endings} · ${bom ? tr("BOM あり", "BOM") : tr("BOM なし", "no BOM")}`;
}

function StashTextFormat({ before, after }: { before: string; after: string }) {
  const original = checkpointTextFormat(before);
  const modified = checkpointTextFormat(after);
  if (original.bom === modified.bom && original.ending === modified.ending)
    return null;

  return (
    <output
      className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-grove-dim"
      aria-label={tr("本文の形式", "Text format")}
    >
      <span>
        {tr("変更前", "Before")} {formatLabel(original)}
      </span>
      <span aria-hidden="true">→</span>
      <span>
        {tr("変更後", "After")} {formatLabel(modified)}
      </span>
      <span>
        {tr(
          "件数は本文の変更箇所を示します。",
          "The count shows changed sections of text.",
        )}
      </span>
    </output>
  );
}
