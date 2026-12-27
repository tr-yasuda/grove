import { lazy, Suspense } from "react";
import { call } from "../../shared/bridge.ts";
import { Check, Problem, RefreshCw } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";
import type { useWorkspace } from "./useWorkspace.ts";

const SqliteSnapshot = lazy(() => import("../sqlite/SqliteSnapshot.tsx"));

const Code = lazy(async () => {
  if (!english) await import("monaco-editor/nls/lang/ja.js");
  return { default: (await import("./Code.tsx")).Code };
});

type Canvas = ReturnType<typeof useWorkspace>["canvas"];
export function EditorCanvas({
  canvas,
  split,
}: {
  canvas: Canvas;
  split: boolean;
}) {
  const {
    id,
    current,
    preview,
    key,
    isImage,
    sqliteOpened,
    readingSnapshot,
    reloadPreview,
    imageOpened,
    comparing,
    warning,
    setWarning,
    retryCanvas,
    anchor,
    rev,
    compiled,
    dirty: dirtyRef,
    editing,
    saveFile,
    base,
    previous,
  } = canvas;
  if (warning)
    return (
      <div className="canvas">
        <div className="blank flex-col px-[16px]">
          <Problem aria-hidden="true" />
          <div role="alert" className="max-h-1/2 overflow-auto wrap-anywhere">
            {warning}
          </div>
          <button type="button" onClick={retryCanvas}>
            <RefreshCw aria-hidden="true" />
            {tr("再試行", "Retry")}
          </button>
        </div>
      </div>
    );
  return (
    <div className="canvas">
      <Suspense
        fallback={
          <div className="hint">
            {tr("エディターを開いています…", "Opening editor…")}
          </div>
        }
      >
        {current && preview?.key === key ? (
          preview.sqlite ? (
            <SqliteSnapshot
              key={key}
              bytes={preview.sqlite}
              readingSource={readingSnapshot}
              onOpened={sqliteOpened}
              onReload={reloadPreview}
            />
          ) : isImage ? (
            <div className="image-preview grid h-full place-items-center overflow-auto">
              <img
                key={key}
                className="max-h-full max-w-full object-contain"
                src={preview.after}
                alt={current}
                onLoad={imageOpened}
                onError={() =>
                  setWarning(
                    tr(
                      "画像を読み込めませんでした",
                      "Could not load the image",
                    ),
                  )
                }
              />
            </div>
          ) : (
            <Code
              revisionKey={key}
              modeChange={canvas.modeChange}
              anchor={anchor}
              session={id}
              projectFiles={canvas.projectFiles}
              projectRevision={canvas.projectRevision}
              path={current}
              before={preview.before}
              after={preview.after}
              location={canvas.fileLocation}
              openLocation={canvas.openWorktreeLocation}
              split={split}
              onDirty={(isDirty) => {
                dirtyRef.current = isDirty;
              }}
              onSave={compiled ? undefined : saveFile}
              originContext={
                editing
                  ? undefined
                  : {
                      base,
                      target: rev,
                      oldPath: previous ?? current,
                      head: canvas.worktreeHead,
                    }
              }
              onComment={
                editing
                  ? undefined
                  : (side, start, end, code, text) =>
                      call("note", id, {
                        path: current,
                        oldPath: previous ?? current,
                        side,
                        start,
                        end,
                        code,
                        text,
                        base,
                        target: rev,
                      })
              }
            />
          )
        ) : (current || comparing) && !editing ? (
          <Code loading session={id} />
        ) : (
          <output className="blank">
            {current ? (
              tr("読み込み中…", "Loading…")
            ) : editing ? (
              tr("ファイルを選択してください", "Choose a file")
            ) : canvas.hasUnsupportedChanges ? (
              tr(
                "変更されたパスを UTF-8 で読めません。",
                "Changed paths aren't valid UTF-8.",
              )
            ) : (
              <>
                <Check aria-hidden="true" />
                {tr(
                  "選択した2つの版に差分はありません",
                  "No differences between the selected versions",
                )}
              </>
            )}
          </output>
        )}
      </Suspense>
    </div>
  );
}
