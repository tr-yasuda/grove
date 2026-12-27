import { useState } from "react";
import { ja, tr } from "../../shared/ja.ts";
import { previewSpringCron, type CronPreview } from "./preview.ts";

const fieldClass =
  "mt-1 block w-full min-w-0 rounded border border-grove-line bg-[#101412] px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-grove-green";

const messages = {
  dialect: tr("cron の方言を選んでください。", "Choose the cron dialect."),
  invalidExpression: tr(
    "Spring の cron 式を入力してください。",
    "Enter a valid Spring cron expression.",
  ),
  unsupportedExpression: tr(
    "この式の構文には対応していません。",
    "This expression uses unsupported syntax.",
  ),
  expressionTooLong: tr(
    "cron 式は 2,048 文字以内で入力してください。",
    "Enter a cron expression of at most 2,048 characters.",
  ),
  disabled: tr(
    "このスケジュールは無効です（-）。",
    "This schedule is disabled (-).",
  ),
  runtimeExpression: tr(
    "実行時に解決される式です。解決後の値を入力してください。",
    "This expression is resolved at runtime. Enter the resolved value.",
  ),
  skippedDate: tr(
    "日付指定が、タイムゾーン変更で消えた日と重なります。実行環境の Spring で確認してください。",
    "The date rule falls on a day skipped by a time zone change. Check it in your Spring runtime.",
  ),
  unsupportedOffsetChange: tr(
    "この日の UTC オフセット変更には対応していません。実行環境の Spring で確認してください。",
    "This date has an unsupported UTC offset change. Check it in your Spring runtime.",
  ),
  unsupportedFirstWeekday: tr(
    "1W の候補が土曜に始まる月の 3 日です。実行環境の Spring で確認してください。",
    "The 1W candidate is the 3rd of a month starting on Saturday. Check it in your Spring runtime.",
  ),
  noMatch: tr(
    "探索範囲内に次の一致がありません。",
    "No next match was found in the search range.",
  ),
  invalidZone: tr(
    "タイムゾーンに UTC または Asia/Tokyo などを入力してください。",
    "Enter UTC or a time zone such as Asia/Tokyo.",
  ),
  invalidReference: tr(
    "基準時刻に UTC オフセット付きの日時を入力してください。",
    "Enter a reference instant with a UTC offset.",
  ),
};

type Report = ReturnType<typeof previewSpringCron> | { kind: "dialect" };

function CronMatches({ preview }: { preview: CronPreview }) {
  if (preview.kind !== "match")
    return (
      <p className="m-0 wrap-anywhere text-grove-dim">
        {messages[preview.kind]}
      </p>
    );

  return (
    <ol className="m-0 divide-y divide-grove-line pl-0">
      {preview.matches.map(({ instant, localTime }) => (
        <li className="grid gap-0.5 py-1.5" key={instant}>
          <strong className="font-mono text-xs wrap-anywhere">
            {localTime}
          </strong>
          <time
            className="ml-0 font-mono text-xs wrap-anywhere text-grove-dim"
            dateTime={instant}
          >
            {instant}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function SpringCronPanel({ close }: { close: () => void }) {
  const [report, setReport] = useState<Report>();
  const [compare, setCompare] = useState(false);
  const [reference] = useState(() => new Date().toISOString());

  return (
    <section className="palette min-w-0 max-w-[660px] max-[640px]:max-h-[83vh]">
      <h3 className="m-0 border-b border-grove-line px-4 py-3 text-sm font-medium">
        {ja("Spring cron preview")}
      </h3>
      <form
        className="grid gap-3 p-4 text-sm max-[640px]:gap-2"
        noValidate
        onChange={() => setReport(undefined)}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const zone = String(fields.get("zone") ?? "").trim();
          const reference = String(fields.get("reference") ?? "").trim();
          setReport(
            fields.get("dialect") !== "spring"
              ? { kind: "dialect" }
              : previewSpringCron(
                  {
                    after: String(fields.get("expression") ?? ""),
                    before: compare
                      ? String(fields.get("before") ?? "")
                      : undefined,
                  },
                  zone,
                  reference,
                ),
          );
        }}
      >
        <label>
          {tr("cron の方言", "Cron dialect")}
          <select
            className={fieldClass + " max-w-64"}
            name="dialect"
            defaultValue=""
            required
          >
            <option value="" disabled>
              {tr("選択してください", "Choose a dialect")}
            </option>
            <option value="spring">
              {tr("Spring（6 欄）", "Spring (6 fields)")}
            </option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4 flex-none p-0 accent-grove-green focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-grove-green"
            checked={compare}
            onChange={(event) => setCompare(event.currentTarget.checked)}
          />
          {tr("変更前後を比較", "Compare before and after")}
        </label>
        <label hidden={!compare}>
          {tr("変更前の cron 式", "Before cron expression")}
          <input
            className={fieldClass + " font-mono"}
            name="before"
            autoComplete="off"
            spellCheck={false}
            placeholder="0 30 9 * * MON-FRI"
            disabled={!compare}
          />
        </label>
        <label>
          {compare
            ? tr("変更後の cron 式", "After cron expression")
            : tr("cron 式", "Cron expression")}
          <input
            className={fieldClass + " font-mono"}
            name="expression"
            autoComplete="off"
            spellCheck={false}
            placeholder="0 30 9 * * MON-FRI"
          />
        </label>
        <div className="grid gap-2 min-[640px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] min-[640px]:gap-3">
          <label>
            {tr("タイムゾーン", "Time zone")}
            <input
              className={fieldClass + " font-mono"}
              name="zone"
              autoComplete="off"
              spellCheck={false}
              placeholder="Asia/Tokyo"
              required
            />
          </label>
          <label>
            {tr("基準時刻", "Reference instant")}
            <input
              className={fieldClass + " font-mono"}
              name="reference"
              autoComplete="off"
              spellCheck={false}
              defaultValue={reference}
              required
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="primary">
            {tr("次の一致を調べる", "Find next match")}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        <div aria-live="polite">
          {report && report.kind !== "results" && (
            <p className="m-0 text-[#ffd7ce]">{messages[report.kind]}</p>
          )}
          {report?.kind === "results" && (
            <div className="grid gap-2 border-t border-grove-line pt-3">
              <p className="m-0 text-xs text-grove-dim">
                {tr(
                  "指定条件から計算した一致時刻です。実行環境での実行は確認していません。",
                  "Matching times are calculated from the entered values. Runtime execution is unverified.",
                )}
              </p>
              <div
                className={
                  report.before
                    ? "grid gap-3 min-[640px]:grid-cols-2"
                    : undefined
                }
              >
                {report.before && (
                  <section aria-label={tr("変更前", "Before")}>
                    <h4 className="m-0">{tr("変更前", "Before")}</h4>
                    <CronMatches preview={report.before} />
                  </section>
                )}
                <section
                  aria-label={
                    report.before
                      ? tr("変更後", "After")
                      : tr("次の一致", "Next matches")
                  }
                >
                  <h4 className="m-0">
                    {report.before
                      ? tr("変更後", "After")
                      : tr("次の一致", "Next matches")}
                  </h4>
                  <CronMatches preview={report.after} />
                </section>
              </div>
            </div>
          )}
        </div>
      </form>
    </section>
  );
}
