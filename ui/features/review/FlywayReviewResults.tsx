import { useState } from "react";
import type {
  FlywayChange,
  FlywayMigration,
  FlywayReviewResult,
  FlywayReviewSide,
  FlywayScript,
  FlywaySource,
} from "../../../src/modules/flyway/reviewContract.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

const sideLabel = {
  base: tr("比較元", "Before"),
  worktree: tr("作業ツリー", "Worktree"),
};
const statusLabel = {
  added: tr("追加", "Added"),
  removed: tr("削除", "Removed"),
  modified: tr("内容の変更", "Content changed"),
  renamed: tr("改名・移動", "Renamed or moved"),
};

type OpenSource = (side: FlywayReviewSide, source: FlywaySource) => void;

function migrationLabel(migration: FlywayMigration) {
  return migration.kind === "versioned"
    ? `V${migration.version}`
    : `${tr("反復型", "Repeatable")} · ${migration.description || tr("説明なし", "No description")}`;
}

function ScriptSources({
  side,
  script,
  open,
}: {
  side: FlywayReviewSide;
  script: FlywayScript;
  open: OpenSource;
}) {
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <span className="wrap-anywhere">
        {script.description || tr("説明なし", "No description")}
      </span>
      {[script.sql, script.config]
        .filter((source) => source !== undefined)
        .map((source) => (
          <button
            type="button"
            key={source.path}
            aria-label={`${sideLabel[side]} · ${source.path}`}
            className="max-w-full text-left font-mono underline decoration-grove-dim underline-offset-2 wrap-anywhere whitespace-normal"
            onClick={() => open(side, source)}
          >
            {source.path}
          </button>
        ))}
    </div>
  );
}

function MigrationSides({
  before,
  after,
  open,
}: {
  before: FlywayScript[];
  after: FlywayScript[];
  open: OpenSource;
}) {
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      {(
        [
          ["base", before],
          ["worktree", after],
        ] as const
      ).map(([side, scripts]) => (
        <div className="grid min-w-0 content-start gap-1" key={side}>
          <span className="text-xs text-grove-dim">{sideLabel[side]}</span>
          {scripts.length ? (
            scripts.map((script) => (
              <ScriptSources
                key={script.sql.path}
                side={side}
                script={script}
                open={open}
              />
            ))
          ) : (
            <span aria-label={tr("ファイルなし", "No file")}>—</span>
          )}
        </div>
      ))}
    </div>
  );
}

function Change({ change, open }: { change: FlywayChange; open: OpenSource }) {
  const before = "before" in change ? [change.before] : [];
  const after = "after" in change ? [change.after] : [];
  return (
    <li className="grid min-w-0 gap-2 rounded border border-grove-line p-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere">
        <strong>{migrationLabel(change.migration)}</strong>
        <span>{statusLabel[change.status]}</span>
        {"sqlChanged" in change && change.sqlChanged && (
          <span className="text-xs text-grove-dim">
            {tr("SQL 本文", "SQL text")}
          </span>
        )}
        {"configChanged" in change && change.configChanged && (
          <span className="text-xs text-grove-dim">.sql.conf</span>
        )}
      </div>
      <MigrationSides before={before} after={after} open={open} />
    </li>
  );
}

export function FlywayReviewResults({
  result,
}: {
  result: Extract<FlywayReviewResult, { kind: "compared" }>;
}) {
  const [source, setSource] = useState<{
    side: FlywayReviewSide;
    file: FlywaySource;
  }>();
  const open: OpenSource = (side, file) => setSource({ side, file });
  const close = () => setSource(undefined);
  if (!result.changes.length && !result.collisions.length)
    return (
      <output>
        {tr(
          "指定したルートで、既定の命名規則に従う移行ファイルに差分はありません。",
          "No changes to migrations with default SQL names in the selected roots.",
        )}
      </output>
    );
  return (
    <>
      <output className="text-grove-dim">
        {tr(
          `衝突 ${result.collisions.length} 件 · 差分 ${result.changes.length} 件`,
          `Collisions ${result.collisions.length} · Changes ${result.changes.length}`,
        )}
      </output>
      {result.collisions.length > 0 && (
        <section
          className="grid min-w-0 gap-2"
          aria-label={tr("移行の衝突", "Migration collisions")}
        >
          <h2 className="m-0 text-sm font-semibold text-amber-200">
            {tr("移行の衝突", "Migration collisions")}
          </h2>
          <ul className="m-0 grid min-w-0 list-none gap-2 p-0">
            {result.collisions.map(({ migration, before, after }) => (
              <li
                key={JSON.stringify(migration)}
                className="grid min-w-0 gap-2 rounded border border-amber-500/50 p-3"
              >
                <strong className="text-amber-200 wrap-anywhere">
                  {migrationLabel(migration)}
                </strong>
                <MigrationSides before={before} after={after} open={open} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.changes.length > 0 && (
        <section
          className="grid min-w-0 gap-2"
          aria-label={tr("移行ファイルの差分", "Migration file changes")}
        >
          <h2 className="m-0 text-sm font-semibold">
            {tr("移行ファイルの差分", "Migration file changes")}
          </h2>
          <ul className="m-0 grid min-w-0 list-none gap-2 p-0">
            {result.changes.map((change) => (
              <Change
                key={JSON.stringify(change.migration)}
                change={change}
                open={open}
              />
            ))}
          </ul>
        </section>
      )}
      {source && (
        <CapturedSource side={source.side} file={source.file} close={close} />
      )}
    </>
  );
}

function CapturedSource({
  side,
  file,
  close,
}: {
  side: FlywayReviewSide;
  file: FlywaySource;
  close: () => void;
}) {
  const [showLineEndings, setShowLineEndings] = useState(false);
  const { path, text } = file;
  const lineEndings = [
    text.includes("\r\n") && "CRLF",
    /(?<!\r)\n/u.test(text) && "LF",
    /\r(?!\n)/u.test(text) && "CR",
  ]
    .filter(Boolean)
    .join(", ");
  const displayedText = showLineEndings
    ? text.replace(/\r\n|[\r\n]/gu, (ending) => {
        if (ending === "\r\n") return " [CRLF]\n";
        return ending === "\r" ? " [CR]\n" : " [LF]\n";
      })
    : text;
  return (
    <Modal title={tr("比較時点のソース", "Captured source")} close={close}>
      <section className="dialog grid w-[min(780px,94vw)] min-w-0 gap-3 p-4 text-sm sm:p-5">
        <header className="flex items-start justify-between gap-2">
          <div className="grid min-w-0 gap-1 wrap-anywhere">
            <strong>
              {sideLabel[side]} · {tr("読み取り専用", "Read-only")}
            </strong>
            <code>{path}</code>
          </div>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-grove-dim">
            {lineEndings
              ? tr(`改行コード ${lineEndings}`, `Line endings ${lineEndings}`)
              : tr("改行なし", "No line breaks")}
            {lineEndings &&
              !/[\r\n]$/u.test(text) &&
              tr(" · 末尾に改行なし", " · No final line break")}
          </span>
          {lineEndings && (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                className="m-0 w-auto p-0"
                checked={showLineEndings}
                onChange={(event) =>
                  setShowLineEndings(event.currentTarget.checked)
                }
              />
              {tr("改行を表示", "Show line endings")}
            </label>
          )}
        </div>
        <textarea
          aria-label={tr("ソース本文", "Source text")}
          value={displayedText}
          readOnly
          rows={Math.min(10, text.split(/\r\n|[\r\n]/u, 10).length + 1)}
          spellCheck={false}
          wrap="off"
          className="m-0 max-h-[55vh] min-w-0 resize-y overflow-auto rounded border border-grove-line bg-[#101412] p-3 font-mono"
        />
      </section>
    </Modal>
  );
}
