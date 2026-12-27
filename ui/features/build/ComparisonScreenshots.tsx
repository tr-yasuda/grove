import { useEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

type ComparisonRows = Awaited<ReturnType<typeof call<"jobComparisons">>>;
type ScreenshotRows = Awaited<
  ReturnType<typeof call<"jobComparisonScreenshots">>
>;

type ScreenshotStatus = NonNullable<ComparisonRows[number]["screenshotStatus"]>;
function screenshotMessage(
  status: ScreenshotStatus,
  task: ComparisonRows[number]["state"],
) {
  switch (status) {
    case "exists":
      return tr(
        "開始前から PNG があるため、起動を中止しました。",
        "The task did not start because the PNG already existed.",
      );
    case "unsafe":
      return tr(
        "出力先のリンクやアクセス状態を確認してください。",
        "Check the output path for links and permissions.",
      );
    case "missing":
      return tr(
        "指定した PNG が出力されませんでした。",
        "The task did not create the specified PNG.",
      );
    case "changed":
      return tr(
        "出力または作業先が変わり、画像を取得できませんでした。",
        "The output or worktree changed before the image could be saved.",
      );
    case "tooLarge":
      return tr(
        "PNG が 2 MiB、1200 万画素、または1辺8192 pxの上限を超えています。",
        "The PNG exceeds 2 MiB, 12 million pixels, or 8192 px on one side.",
      );
    case "invalid":
      return tr(
        "有効な静止 PNG として開けません。",
        "This file could not be opened as a static PNG.",
      );
    case "expired":
      return tr(
        "保存上限を超えたため画像を削除しました。",
        "The saved image expired under the retention limit.",
      );
    case "removed":
      return tr(
        "保存画像を履歴から削除しました。",
        "The saved image was removed from history.",
      );
    case "saved":
      return tr("画像を読み込み中…", "Loading image…");
    case "requested":
      if (task === "running")
        return tr(
          "タスクの終了を待っています。",
          "Waiting for the task to finish.",
        );
      if (task === "interrupted")
        return tr(
          "タスクを中断したため、画像を保存していません。",
          "The task was interrupted before the image could be saved.",
        );
      if (task === "failed")
        return tr(
          "タスクが失敗したため、画像を保存していません。",
          "The task failed before the image could be saved.",
        );
      return tr(
        "開始版と画像の対応を確認できません。",
        "Could not associate the image with the starting snapshot.",
      );
  }
}

function TaskScreenshot({
  image,
  label,
}: {
  image: { url: string; width: number; height: number };
  label: string;
}) {
  const [invalid, setInvalid] = useState(false);
  return invalid ? (
    <p>{screenshotMessage("invalid", "completed")}</p>
  ) : (
    <>
      <img
        className="block h-auto max-h-96 max-w-full rounded-sm object-contain object-top"
        src={image.url}
        alt={label}
        width={image.width}
        height={image.height}
        onError={() => setInvalid(true)}
      />
      <figcaption className="pt-1 text-xs text-grove-dim">
        {image.width} × {image.height} px
      </figcaption>
    </>
  );
}

export function ComparisonScreenshots({
  source,
  batch,
  rows,
  reload,
}: {
  source: string;
  batch: string;
  rows: ComparisonRows;
  reload: () => void;
}) {
  const path = rows.find((row) => row.screenshotPath)?.screenshotPath;
  const finished = rows.every((row) => row.state !== "running");
  const [removed, setRemoved] = useState(false);
  const hasSavedImage =
    !removed && rows.some((row) => row.screenshotStatus === "saved");
  const [screenshots, setScreenshots] = useState<ScreenshotRows>();
  const [issue, setIssue] = useState("");
  const [removing, setRemoving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!finished || !hasSavedImage) return;
    let active = true;
    void call("jobComparisonScreenshots", source, batch).then(
      (images) => {
        if (active) setScreenshots(images);
      },
      () => {
        if (active)
          setIssue(
            tr(
              "保存画像を読み込めません。",
              "Could not load the saved images.",
            ),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [source, batch, finished, hasSavedImage, attempt]);
  if (!path) return null;

  async function remove() {
    setRemoving(true);
    setIssue("");
    try {
      await call("removeJobComparisonScreenshots", source, batch);
      setRemoved(true);
      setScreenshots(undefined);
      if (
        document.activeElement === document.body ||
        document.activeElement === removeButton.current
      )
        panel.current?.focus();
      reload();
    } catch {
      setIssue(
        tr("保存画像を削除できません。", "Could not remove the saved images."),
      );
    } finally {
      setRemoving(false);
    }
  }

  const heading = tr("タスクのスクリーンショット", "Task screenshots");
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={heading}
      data-task-screenshots
      className="grid gap-2 border-t border-grove-line py-2"
    >
      <strong>{heading}</strong>
      <code className="wrap-anywhere text-xs">{path}</code>
      <p>
        {tr(
          "各版を開始点にしたタスクの出力です。ブラウザーが接続した先と表示した版は、撮影タスクと画像で確認してください。",
          "These images come from tasks started on the selected snapshots. Check the capture task and the images for the server and page version the browser actually used.",
        )}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {rows.map((row) => {
          const side = row.side === 0 ? "A" : "B";
          const screenshot =
            hasSavedImage &&
            screenshots?.find((entry) => entry.side === row.side);
          const status =
            removed && row.screenshotStatus === "saved"
              ? "removed"
              : screenshot
                ? screenshot.status
                : row.screenshotStatus;
          return (
            <figure key={row.child} className="m-0 min-w-0 bg-[#111713] p-2">
              <strong className="mb-1 block" title={row.target}>
                {side} · {row.target.slice(0, 8)}
              </strong>
              {screenshot &&
              screenshot.status === "saved" &&
              screenshot.url !== undefined ? (
                <TaskScreenshot
                  image={screenshot}
                  label={tr(
                    `${side} のタスク出力画像`,
                    `${side} task screenshot`,
                  )}
                />
              ) : (
                status && (
                  <p>
                    {!finished && status === "saved"
                      ? tr(
                          "もう一方のタスクの終了を待っています。",
                          "Waiting for the other task to finish.",
                        )
                      : screenshotMessage(status, row.state)}
                  </p>
                )
              )}
            </figure>
          );
        })}
      </div>
      {finished && hasSavedImage && (
        <button
          type="button"
          className="justify-self-start"
          disabled={removing}
          ref={removeButton}
          onClick={remove}
        >
          {tr("保存画像を履歴から削除", "Remove saved images from history")}
        </button>
      )}
      {issue && (
        <div role="alert">
          {issue}{" "}
          <button
            type="button"
            onClick={() => {
              setIssue("");
              setAttempt((value) => value + 1);
            }}
          >
            {tr("再読み込み", "Reload")}
          </button>
        </div>
      )}
    </section>
  );
}
