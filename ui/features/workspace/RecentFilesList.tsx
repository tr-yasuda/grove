import { useLayoutEffect, useRef } from "react";
import { FileCode2 } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

export function RecentFilesList({
  paths,
  files,
  checking,
  current,
  loadingCurrent,
  open,
  showLocations,
  close,
}: {
  paths: string[];
  files?: string[];
  checking: boolean;
  current?: string;
  loadingCurrent?: boolean;
  open: (path: string) => void;
  showLocations?: () => void;
  close: () => void;
}) {
  const visible = files ? paths.filter((path) => files.includes(path)) : [];
  const waitingForFiles = paths.length > 0 && !files && checking;
  const firstOpenablePath = visible.find((path) => path !== current);
  const firstFile = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterLoading = useRef(waitingForFiles);
  function keepUserFocus() {
    focusAfterLoading.current = false;
  }
  useLayoutEffect(() => {
    if (waitingForFiles || !focusAfterLoading.current) return;
    focusAfterLoading.current = false;
    if (document.activeElement === closeButton.current)
      firstFile.current?.focus();
  }, [waitingForFiles]);

  let message = tr(
    "このセッションで最近開いたファイルはありません。",
    "No recent files in this session.",
  );
  if (paths.length && !files)
    message = waitingForFiles
      ? tr("ファイル一覧を確認中…", "Checking the file list…")
      : tr(
          "ファイル一覧を取得できませんでした。閉じて変更を再読み込みしてください。",
          "Couldn't get the file list. Close this dialog and refresh changes.",
        );
  else if (paths.length && !visible.length)
    message = tr(
      "最近開いたファイルは現在の作業ツリーにありません。",
      "The recent files are no longer in this worktree.",
    );
  return (
    <section className="palette max-w-[520px]">
      <h3 className="m-0 border-b border-grove-line px-4 py-3 text-sm font-medium">
        {ja("Recent files")}
      </h3>
      {visible.length ? (
        <ul className="results m-0 max-h-[55vh] list-none overflow-y-auto">
          {visible.map((path) => {
            const separator = path.lastIndexOf("/");
            const isCurrent = path === current;
            return (
              <li key={path}>
                <button
                  type="button"
                  ref={path === firstOpenablePath ? firstFile : undefined}
                  aria-label={path}
                  aria-current={isCurrent ? "true" : undefined}
                  disabled={isCurrent}
                  className="disabled:opacity-100"
                  title={path}
                  onClick={() => open(path)}
                >
                  <FileCode2 aria-hidden="true" className="shrink-0" />
                  <span
                    className={
                      separator >= 0
                        ? "ellipsis max-w-[55%] shrink-0 font-mono"
                        : "ellipsis font-mono"
                    }
                  >
                    {path.slice(separator + 1)}
                  </span>
                  {separator >= 0 && (
                    <span className="ellipsis min-w-0 text-grove-dim">
                      {path.slice(0, separator + 1)}
                    </span>
                  )}
                  {isCurrent && (
                    <span className="ml-auto shrink-0 text-grove-dim">
                      {loadingCurrent
                        ? tr("読み込み中", "Loading")
                        : tr("表示中", "Current")}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <output className="block px-4 py-4 text-sm text-grove-dim">
          {message}
        </output>
      )}
      <div className="flex justify-end gap-2 border-t border-grove-line px-3 py-2">
        <button
          type="button"
          ref={closeButton}
          onBlur={keepUserFocus}
          onPointerDown={keepUserFocus}
          onKeyDown={(event) => {
            // Space activates the button on keyup.
            if (event.key === " ") keepUserFocus();
          }}
          onClick={close}
        >
          {tr("閉じる", "Close")}
        </button>
        {showLocations && (
          <button type="button" onClick={showLocations}>
            {ja("Recent locations")}
          </button>
        )}
      </div>
    </section>
  );
}
