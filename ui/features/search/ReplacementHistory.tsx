import type { RefObject } from "react";
import type { ReplacementResult } from "../../../src/modules/workspace/projectReplace.ts";
import { tr } from "../../shared/ja.ts";

export function ReplacementHistory({
  result,
  heading,
  unavailable,
  canRestore,
  review,
  readBackup,
}: {
  result: ReplacementResult;
  heading: RefObject<HTMLHeadingElement | null>;
  unavailable: boolean;
  canRestore: boolean;
  review: (choice: { key: string; path: string; restoreKey: string }) => void;
  readBackup: (key: string, backupKey: string) => void;
}) {
  const batches = result.previous ? [result, result.previous] : [result];
  return (
    <div className="border-t border-grove-line px-4 py-2 text-xs">
      <h3 ref={heading} tabIndex={-1} className="font-medium">
        {tr("前回の置換結果", "Last replacement")}
      </h3>
      <div className="max-h-[30vh] overflow-auto">
        {batches.map((batch, index) => (
          <section key={batch.key}>
            {index > 0 && (
              <h4 className="mt-2 font-medium">
                {tr("その前の置換", "Earlier replacement")}
              </h4>
            )}
            {batch.stopped && (
              <p role="alert" className="mt-1 break-all text-[#ffd4c9]">
                {tr(
                  `このファイルの書き込みで停止しました。 ${batch.stopped}`,
                  `Stopped while writing ${batch.stopped}.`,
                )}
              </p>
            )}
            <ul className="m-0 mt-1 list-none p-0">
              {batch.files.map(
                ({
                  path,
                  state,
                  restoreKey,
                  restoreAfter,
                  backupKey,
                  durabilityUnconfirmed,
                }) => (
                  <li
                    key={path}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-b border-grove-line py-1"
                  >
                    <strong className="min-w-0 font-normal break-all">
                      {path}
                    </strong>
                    <span>
                      {
                        {
                          applied: tr("置換済み", "Replaced"),
                          unchanged: tr("未反映", "Not applied"),
                          restored: tr("復元済み", "Restored"),
                          changed: tr("別の変更あり", "Changed"),
                          unavailable: tr("参照できません", "Unavailable"),
                        }[state]
                      }
                    </span>
                    {durabilityUnconfirmed && (
                      <span className="col-span-2 text-[#ffd4c9]">
                        {tr(
                          "書き込みの永続化は未確認です。ファイルの内容を確認してください。",
                          "Durability unconfirmed. Check the file contents.",
                        )}
                      </span>
                    )}
                    {restoreAfter && (
                      <span className="col-span-full break-all text-[#acbcb2]">
                        {tr(
                          `先に ${restoreAfter} を復元してください。`,
                          `Restore ${restoreAfter} first.`,
                        )}
                      </span>
                    )}
                    {backupKey && (
                      <button
                        type="button"
                        className="col-start-2 justify-self-end"
                        aria-label={tr(
                          `${path} の退避内容を確認`,
                          `View backup for ${path}`,
                        )}
                        disabled={unavailable}
                        onClick={() => readBackup(batch.key, backupKey)}
                      >
                        {tr("退避内容を確認", "View backup")}
                      </button>
                    )}
                    {restoreKey && (
                      <button
                        type="button"
                        className="col-start-2 justify-self-end"
                        disabled={unavailable || !canRestore}
                        data-restore-key={restoreKey}
                        aria-label={tr(`${path} を元に戻す`, `Restore ${path}`)}
                        onClick={() =>
                          review({ key: batch.key, path, restoreKey })
                        }
                      >
                        {tr("元に戻す", "Restore")}
                      </button>
                    )}
                  </li>
                ),
              )}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
