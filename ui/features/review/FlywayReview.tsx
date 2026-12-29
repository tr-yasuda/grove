import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type {
  FlywayReviewResult,
  FlywayRootInputLimits,
} from "../../../src/modules/flyway/reviewContract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { FlywayReviewResults } from "./FlywayReviewResults.tsx";

const title = tr("Flyway SQL の差分", "Flyway SQL changes");
const limits = { roots: 16, pathLength: 1024 } satisfies FlywayRootInputLimits;

function parseRoots(locations: string) {
  const entries = locations
    .split(/\r?\n/u)
    .map((path, index) => ({ path, line: index + 1 }))
    .filter(({ path }) => path.trim() !== "");
  if (entries.length > limits.roots)
    return {
      error: tr(
        `SQL ルートは最大${limits.roots}個です。行を減らしてください。`,
        `Enter at most ${limits.roots} SQL roots. Remove some lines.`,
      ),
    };
  for (const { path, line } of entries) {
    if (path.length > limits.pathLength)
      return {
        error: tr(
          `${line}行目は${limits.pathLength}文字以内で指定してください。`,
          `Line ${line} must be at most ${limits.pathLength} characters.`,
        ),
      };
    if (path === ".") continue;
    if (
      /[\p{Cc}\p{Cs}]/u.test(path) ||
      path
        .split("/")
        .some(
          (part) =>
            !part || part === "." || part === ".." || /^\.git$/iu.test(part),
        )
    )
      return {
        error: tr(
          `${line}行目は作業ツリーからの相対フォルダーを指定してください。先頭の ./ と末尾の / は省きます。`,
          `Line ${line} must be a worktree-relative directory. Omit a leading ./ or trailing /.`,
        ),
      };
  }
  return { roots: entries.map(({ path }) => path) };
}

type Props = { session: string; base: string };

export function FlywayReview(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="shrink-0"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        Flyway
      </button>
      {open && <FlywayDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function FlywayDialog({ session, base, close }: Props & { close: () => void }) {
  const [locations, setLocations] = useState("");
  const [result, setResult] = useState<FlywayReviewResult | "requestFailed">();
  const [rootError, setRootError] = useState<string>();
  const [comparing, setComparing] = useState(false);
  const pending = useRef<string>(undefined);
  const instructions = useId();
  const errorId = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(
    () => () => {
      const request = pending.current;
      pending.current = undefined;
      if (request)
        void call("cancelFlywayMigrationReview", session, request).catch(
          () => {},
        );
    },
    [session],
  );

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !locations.trim()) return;
    setResult(undefined);
    const parsed = parseRoots(locations);
    if (parsed.roots === undefined) {
      setRootError(parsed.error);
      field.current?.focus();
      return;
    }
    setRootError(undefined);
    const ticket = crypto.randomUUID();
    pending.current = ticket;
    setComparing(true);
    const response = await call(
      "compareFlywayMigrations",
      session,
      { base, roots: parsed.roots },
      ticket,
    ).catch(() => "requestFailed" as const);
    if (pending.current !== ticket) return;
    pending.current = undefined;
    setComparing(false);
    setResult(response);
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(780px,94vw)] min-w-0 gap-3 p-4 text-sm sm:p-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <strong>{title}</strong>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <p className="m-0 wrap-anywhere">
          {tr("比較元", "Before")} <code title={base}>{base.slice(0, 12)}</code>
          {" → "}
          {tr("作業ツリーの保存済みファイル", "Saved worktree files")}
        </p>
        <form className="grid gap-2" onSubmit={compare}>
          <label className="grid gap-1">
            {tr("SQL ルート", "SQL roots")}
            <textarea
              required
              rows={3}
              className="min-w-0 resize-y rounded border border-grove-line bg-[#101412] p-2 font-mono"
              ref={field}
              aria-describedby={
                rootError ? `${instructions} ${errorId}` : instructions
              }
              aria-invalid={!!rootError}
              value={locations}
              disabled={comparing}
              spellCheck={false}
              onChange={(event) => {
                setLocations(event.currentTarget.value);
                setRootError(undefined);
                setResult(undefined);
              }}
            />
          </label>
          <p id={instructions} className="m-0">
            {tr(
              `作業ツリーからの相対フォルダーを1行ずつ、最大${limits.roots}個指定します。作業ツリー全体は . で指定できます。両方の版に存在し、既定の Flyway SQL 名を使うフォルダーを指定してください。`,
              `Enter one worktree-relative directory per line, up to ${limits.roots}. Use . for the whole worktree. Select directories present on both sides that use default Flyway SQL names.`,
            )}
          </p>
          {rootError && (
            <div id={errorId} role="alert" className="text-amber-200">
              {rootError}
            </div>
          )}
          <button
            type="submit"
            className="primary justify-self-start"
            disabled={comparing || !locations.trim()}
          >
            {tr("比較する", "Compare")}
          </button>
        </form>
        <p className="m-0">
          {tr(
            "比較対象は保存されたファイルのパスと内容です。適用状況とチェックサムは Flyway で確認できます。",
            "This review compares saved file paths and contents. Flyway reports migration status and checksums.",
          )}
        </p>
        {comparing && <output>{tr("SQL を比較中…", "Comparing SQL…")}</output>}
        {result === "requestFailed" && (
          <div role="alert" className="text-amber-200">
            {tr(
              "比較を開始できませんでした。もう一度比較してください。",
              "The comparison could not start. Try comparing again.",
            )}
          </div>
        )}
        {result &&
          result !== "requestFailed" &&
          (result.kind === "compared" ? (
            <FlywayReviewResults result={result} />
          ) : (
            <ReviewProblem result={result} />
          ))}
      </section>
    </Modal>
  );
}

function ReviewProblem({
  result,
}: {
  result: Exclude<FlywayReviewResult, { kind: "compared" }>;
}) {
  if (result.kind === "cancelled")
    return (
      <output>{tr("比較を中止しました。", "Comparison cancelled.")}</output>
    );
  const side =
    result.side === "base"
      ? tr("比較元", "Before")
      : tr("作業ツリー", "Worktree");
  const messages = {
    input: tr(
      "フォルダーまたはファイルを安全に読み取れません。パス、リンク、読み取り権限を確認してください。",
      "A directory or file could not be read safely. Check the path, links and read permissions.",
    ),
    missing: tr(
      "SQL ルートが見つかりません。両方の版にあるフォルダーを指定してください。",
      "A SQL root is missing. Select a directory present on both sides.",
    ),
    limited: tr(
      "読み取り上限を超えました。SQL ルートを絞ってください。",
      "The review exceeded its read limits. Select narrower SQL roots.",
    ),
    unsupported: tr(
      "対応していないファイル名または形式があります。Flyway の命名規則とファイルを確認してください。",
      "A file name or format is unsupported. Check your Flyway naming rules and files.",
    ),
    changed: tr(
      "読み取り中にファイルまたはフォルダーが変わりました。保存が終わってから再比較してください。",
      "A file or directory changed while reading. Compare again after saving.",
    ),
  };
  return (
    <div
      role="alert"
      className="grid gap-1 rounded border border-amber-500/50 p-3 text-amber-200 wrap-anywhere"
    >
      <div className="font-medium">
        {side}
        {result.path && (
          <>
            {" "}
            · <code>{result.path}</code>
          </>
        )}
      </div>
      <div>{messages[result.kind]}</div>
    </div>
  );
}
