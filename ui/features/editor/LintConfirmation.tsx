import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";

export function LintConfirmation({
  title,
  path,
  target,
  description,
  permissionNotice,
  close,
  run,
}: {
  title: string;
  path: string;
  target: {
    cwd: string;
    executionDirectory: string;
    config: string;
    executable: string;
    ignore?: string;
  };
  description: string;
  permissionNotice: string;
  close: () => void;
  run: () => Promise<void>;
}) {
  return (
    <Modal title={title} close={close}>
      <section className="dialog relative max-w-[calc(100vw-1.5rem)]">
        <h3>{title}</h3>
        <p>
          {description} {permissionNotice}
        </p>
        <dl className="my-3 grid gap-2 wrap-anywhere">
          {[
            [tr("作業ツリー", "Worktree"), target.cwd],
            ...(target.executionDirectory !== target.cwd
              ? [
                  [
                    tr("実行ディレクトリ", "Working directory"),
                    target.executionDirectory,
                  ],
                ]
              : []),
            [tr("ファイル", "File"), path],
            [tr("設定ファイル", "Configuration"), target.config],
            ...(target.ignore
              ? [[tr("無視設定ファイル", "Ignore file"), target.ignore]]
              : []),
            [tr("実行ファイル", "Executable"), target.executable],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-[#a8b6ae]">{label}</dt>
              <dd className="m-0">
                <code>{value}</code>
              </dd>
            </div>
          ))}
        </dl>
        <div className="bar flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button type="button" className="primary" onClick={() => void run()}>
            {title}
          </button>
        </div>
      </section>
    </Modal>
  );
}
