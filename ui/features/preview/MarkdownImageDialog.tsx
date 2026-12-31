import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call } from "../../shared/bridge.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";

export function MarkdownImageDialog({
  session,
  path,
  alt,
  title,
  close,
}: {
  session: string;
  path: string;
  alt: string;
  title: string;
  close: () => void;
}) {
  const name = tr("Markdown の画像", "Markdown image");
  const closeLabel = tr("画像を閉じる", "Close image");
  const closeButton = useRef<HTMLButtonElement>(null);
  return createPortal(
    <Modal title={name} close={close}>
      <section className="dialog relative grid w-[min(44rem,calc(100vw-1.5rem))]! min-w-0 grid-cols-1 gap-3 p-4! text-sm">
        <h2 className="m-0 text-base font-semibold">{name}</h2>
        <dl className="m-0 grid grid-cols-1 gap-1.5">
          <div>
            <dt>{tr("パス", "Path")}</dt>
            <dd className="m-0 wrap-anywhere">{path}</dd>
          </div>
          {alt && (
            <div>
              <dt>{tr("代替テキスト", "Alt text")}</dt>
              <dd className="m-0 wrap-anywhere">{alt}</dd>
            </div>
          )}
          {title && (
            <div>
              <dt>{tr("タイトル", "Title")}</dt>
              <dd className="m-0 wrap-anywhere">{title}</dd>
            </div>
          )}
        </dl>
        <WorktreeImage
          key={JSON.stringify([session, path])}
          session={session}
          path={path}
          alt={alt}
          restoreFocus={() => closeButton.current?.focus()}
        />
        <div className="flex justify-end">
          <button
            ref={closeButton}
            type="button"
            data-dialog-initial-focus
            onClick={close}
          >
            {closeLabel}
          </button>
        </div>
      </section>
    </Modal>,
    document.body,
  );
}

const imageDataUrl = /^data:image\/(?:png|jpeg|gif|webp|x-icon);base64,/;

function WorktreeImage({
  session,
  path,
  alt,
  restoreFocus,
}: {
  session: string;
  path: string;
  alt: string;
  restoreFocus: () => void;
}) {
  const [url, setUrl] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void call("image", session, path).then(
      (data) => {
        if (active)
          setUrl(
            typeof data === "string" && imageDataUrl.test(data) ? data : null,
          );
      },
      () => {
        if (active) setUrl(null);
      },
    );
    return () => {
      active = false;
    };
  }, [session, path, attempt]);
  if (url === undefined)
    return <output>{tr("画像を読み込み中…", "Loading image…")}</output>;
  if (url === null)
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="m-0 text-[#ffaaa2]!">
          {tr(
            "画像を表示できませんでした。作業ツリーでファイルを確認してから再試行してください。",
            "Could not display the image. Check the file in the worktree and try again.",
          )}
        </p>
        <button
          type="button"
          onClick={() => {
            restoreFocus();
            setUrl(undefined);
            setAttempt((current) => current + 1);
          }}
        >
          {tr("再試行", "Retry")}
        </button>
      </div>
    );
  return (
    <img
      className="block max-h-[52dvh] max-w-full object-contain"
      src={url}
      alt={alt}
      onError={() => setUrl(null)}
    />
  );
}
