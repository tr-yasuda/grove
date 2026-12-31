import type { RunPanelSelection } from "../runningPrograms/runPanelFocus.ts";
import type { NodeRunState } from "../../../src/modules/nodeRun/contract.ts";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { JavaBinaryPreview } from "../javaBinary/JavaBinaryPreview.tsx";
import { JfrView } from "../jfr/JfrView.tsx";
import { NodeRunPanel } from "../nodeRun/NodeRunPanel.tsx";
import { call } from "../../shared/bridge.ts";
import { Check, Problem, RefreshCw } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";
import { JavaRunPanel } from "../javaRun/JavaRunPanel.tsx";
import { ResourceBundles } from "../resourceBundles/ResourceBundles.tsx";
import type { useWorkspace } from "./useWorkspace.ts";

const SqliteSnapshot = lazy(() => import("../sqlite/SqliteSnapshot.tsx"));

const Code = lazy(async () => {
  if (!english) await import("monaco-editor/nls/lang/ja.js");
  return { default: (await import("./Code.tsx")).Code };
});

const shiftJisName = "Shift_JIS (Windows-31J)";
const encodingNames: Record<"utf-16" | "shift_jis", readonly [string, string]> =
  {
    "utf-16": ["UTF-16（BOM 付き）", "UTF-16 (with BOM)"],
    shift_jis: [shiftJisName, shiftJisName],
  };

const editorCanvasClass =
  "canvas flex flex-col [&>:first-child]:min-h-0 [&>:first-child]:flex-1";

type Canvas = ReturnType<typeof useWorkspace>["canvas"];
export function EditorCanvas({
  canvas,
  split,
  gradleRevision = 0,
  claimOpenFocus,
  runSelection,
}: {
  canvas: Canvas;
  split: boolean;
  gradleRevision?: number;
  claimOpenFocus?: () => boolean;
  runSelection?: RunPanelSelection;
}) {
  const {
    id,
    current,
    preview,
    key,
    isImage,
    isJfr,
    isJavaArchive,
    recordOpenedFile,
    binaryOpened,
    sqliteOpened,
    readingSnapshot,
    reloadPreview,
    imageOpened,
    comparing,
    warning,
    setWarning,
    retryCanvas,
    canChooseEncoding,
    encodingError,
    openWithEncoding,
    reopenAttempt,
    anchor,
    rev,
    compiled,
    dirty: dirtyRef,
    editing,
    saveFile,
    base,
    previous,
  } = canvas;
  const encodingChoices = openWithEncoding
    ? (["utf-16", "shift_jis"] as const).map((encoding) => ({
        encoding,
        names: encodingNames[encoding],
        open: () => openWithEncoding(encoding),
      }))
    : undefined;
  const activeEncodingButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (warning && reopenAttempt && document.activeElement === document.body)
      activeEncodingButton.current?.focus();
  }, [warning, reopenAttempt]);
  const [structureTreeOpen, setStructureTreeOpen] = useState(false);
  const [javaRunRevision, refreshJavaRun] = useState(0);
  const runner = runSelection?.program.runner;
  const javaSelected = runner === "java" || runner === "gradle";
  const javaRunPanel = id && (
    <JavaRunPanel
      key={`java:${id}`}
      session={id}
      revision={javaRunRevision + gradleRevision}
      selection={javaSelected ? runSelection : undefined}
      openLocation={(location, signal) =>
        canvas.openWorktreeLocation(location, undefined, signal)
      }
    />
  );
  const [nodeLaunch, refreshNodeRun] = useState<{
    session: string;
    started?: NodeRunState;
  }>();
  const nodeRun = id && (
    <NodeRunPanel
      key={id}
      session={id}
      launch={nodeLaunch?.session === id ? nodeLaunch : undefined}
      selection={javaSelected ? undefined : runSelection}
      openLocation={(location, signal) =>
        canvas.openWorktreeLocation(location, undefined, signal)
      }
    />
  );
  const runPanels = (
    <div className="grid max-h-[46%] shrink-0 auto-rows-fr empty:hidden">
      {javaRunPanel}
      {nodeRun}
    </div>
  );
  const review =
    !editing && base && rev
      ? { base, target: rev, oldPath: previous }
      : undefined;
  const resourceBundles = id &&
    current?.endsWith(".properties") &&
    ((editing && !preview?.encoding) || review) && (
      <ResourceBundles
        key={key}
        session={id}
        path={current}
        review={review}
        openLocation={(location, signal, report) =>
          canvas.openWorktreeLocation(location, undefined, signal, report, {
            unsaved: tr(
              "編集中のファイルを保存してから定義に移動してください。",
              "Save the current file before opening a definition.",
            ),
            unreadable: tr(
              "定義ファイルを読み込めませんでした。作業ツリーを確認してください。",
              "Could not read the definition file. Check the worktree.",
            ),
            stale: tr(
              "ファイルが変更されたか、行がありません。翻訳差分を再読み込みしてください。",
              "The file changed or the line is missing. Refresh the translation comparison.",
            ),
          })
        }
      />
    );
  if (warning)
    return (
      <div className={editorCanvasClass}>
        <div className="blank flex-col px-[16px]">
          <Problem aria-hidden="true" />
          <div role="alert" className="max-h-1/2 overflow-auto wrap-anywhere">
            {warning}
          </div>
          <button
            type="button"
            onClick={retryCanvas}
            ref={
              canChooseEncoding && reopenAttempt?.encoding
                ? undefined
                : activeEncodingButton
            }
          >
            <RefreshCw aria-hidden="true" />
            {tr("再試行", "Retry")}
          </button>
          {canChooseEncoding && (
            <div className="flex flex-col items-center gap-2">
              <span>
                {tr(
                  "文字コードを指定して読み取り専用で開く",
                  "Open read-only using an encoding",
                )}
              </span>
              <div className="flex flex-wrap justify-center gap-2">
                {encodingChoices?.map(({ encoding, names, open }) => (
                  <button
                    key={encoding}
                    type="button"
                    onClick={open}
                    ref={
                      reopenAttempt?.encoding === encoding
                        ? activeEncodingButton
                        : undefined
                    }
                  >
                    {tr(...names)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {resourceBundles}
        {runPanels}
      </div>
    );
  return (
    <div className={editorCanvasClass}>
      <Suspense
        fallback={
          <div className="hint">
            {tr("エディターを開いています…", "Opening editor…")}
          </div>
        }
      >
        {id && current && isJfr ? (
          <JfrView
            key={key}
            session={id}
            path={current}
            onOpened={() => recordOpenedFile(current)}
          />
        ) : id && current && (isJavaArchive || compiled) ? (
          <JavaBinaryPreview
            key={key}
            session={id}
            path={current}
            archive={isJavaArchive}
            onOpened={binaryOpened}
            onReload={() => reloadPreview()}
          />
        ) : current && preview?.key === key ? (
          preview.sqlite ? (
            <SqliteSnapshot
              key={key}
              session={id}
              path={current}
              projectFiles={canvas.projectFiles}
              bytes={preview.sqlite}
              readingSource={readingSnapshot}
              onOpened={sqliteOpened}
              onReload={() => reloadPreview()}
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
              coverageTarget={canvas.reviewCoverageTarget}
              modeChange={canvas.modeChange}
              anchor={anchor}
              session={id}
              projectFiles={canvas.projectFiles}
              projectRevision={canvas.projectRevision}
              renameWorkspace={canvas.renameWorkspace}
              historyPoints={canvas.historyPoints}
              path={current}
              oldPath={previous}
              before={preview.before}
              after={preview.after}
              location={canvas.fileLocation}
              lineBookmarks={canvas.lineBookmarks}
              viewPosition={canvas.readEditorPosition}
              focusEditor={canvas.focusEditor}
              openLocation={canvas.openWorktreeLocation}
              openMarkdownLink={canvas.openMarkdownLink}
              split={split}
              structureTreeOpen={structureTreeOpen}
              setStructureTreeOpen={setStructureTreeOpen}
              onDirty={(isDirty) => {
                dirtyRef.current = isDirty;
              }}
              sourceEncoding={
                preview.encoding
                  ? {
                      names: encodingNames[preview.encoding],
                      reopenUtf8: retryCanvas,
                    }
                  : undefined
              }
              encodingChoices={preview.encoding ? undefined : encodingChoices}
              encodingError={encodingError}
              focusAfterReopen={!!reopenAttempt}
              claimOpenFocus={claimOpenFocus}
              onSave={compiled || preview.encoding ? undefined : saveFile}
              onJavaRunChange={() => refreshJavaRun((revision) => revision + 1)}
              onNodeRunChange={(started) =>
                refreshNodeRun({ session: id, started })
              }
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
      {resourceBundles}
      {runPanels}
    </div>
  );
}
