import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GradleDebugQuery } from "../../../src/modules/java/gradleDebugContract.ts";
import type { JavaRunPreview } from "../../../src/modules/java/runContract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import type { JUnitTest } from "./junit.ts";
import { parseJavaTrace } from "./parseJavaTrace.ts";

export type GradleDebugReport = {
  path: string;
  content: string;
  busy: boolean;
  started: (close: boolean) => void;
};

export function failedGradleMethod(test: JUnitTest, report: string) {
  if (test.status !== "failed" && test.status !== "error") return;
  if (test.className.includes("$")) return;
  if (!report.endsWith("/TEST-" + test.className + ".xml")) return;
  const method = test.name.replace(/\(\)$/u, "");
  if (!/^(?:[$_]|\p{ID_Start})(?:[$_]|\p{ID_Continue})*$/u.test(method)) return;
  const name = test.className + "." + method;
  const source = test.className.split("$", 1)[0].replaceAll(".", "/") + ".java";
  for (const detail of test.details) {
    if (detail.kind !== "failure" && detail.kind !== "error") continue;
    const frame = parseJavaTrace(detail.trace).frames.find(
      ({ label, location }) =>
        label.split("(", 1)[0].split("/").at(-1) === name &&
        location.sourceTail === source,
    );
    if (frame)
      return { className: test.className, method, line: frame.location.line };
  }
}

export function GradleTestDebug({
  session,
  report,
  selection,
}: {
  session: string;
  report: GradleDebugReport;
  selection: Omit<GradleDebugQuery, "report" | "reportVersion">;
}) {
  const active = useDialogLifetime();
  const button = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  const approval = useRef<string>(undefined);
  const [review, setReview] = useState<JavaRunPreview>();
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [deliveryUnknown, setDeliveryUnknown] = useState(false);
  useLayoutEffect(() => {
    if (review) confirmation.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      button.current?.focus();
    }
  }, [review]);
  useEffect(
    () => () => {
      if (approval.current)
        void call("cancelJavaRunReview", session, approval.current).catch(
          () => {},
        );
    },
    [session],
  );
  function cancel() {
    if (approval.current) {
      void call("cancelJavaRunReview", session, approval.current).catch(
        () => {},
      );
      approval.current = undefined;
    }
    returnFocus.current = true;
    setDeliveryUnknown(false);
    setReview(undefined);
  }
  async function prepare() {
    setWorking(true);
    setMessage("");
    try {
      const bytes = new TextEncoder().encode(report.content);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      if (!active.current) return;
      const result = await call("prepareGradleTestDebug", session, {
        ...selection,
        report: report.path,
        reportVersion: Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join(""),
      });
      if (!("kind" in result)) {
        if (!active.current) {
          await call("cancelJavaRunReview", session, result.approval);
          return;
        }
        approval.current = result.approval;
        setReview(result);
      } else if (active.current) {
        setMessage(
          result.kind === "busy"
            ? tr(
                "このセッションの実行が終わってから再試行してください。",
                "Retry when the execution in this session has finished.",
              )
            : result.kind === "jdk" || result.kind === "gradle"
              ? tr(
                  "Linux と JDI を含む JDK 17 以降が必要です。",
                  "Use Linux and JDK 17 or later with JDI.",
                )
              : tr(
                  "レポートを読み直し、対応する保存済みの Java ソースと Gradle の起動設定を確認してください。",
                  "Reload the report and check the saved Java source and Gradle launcher.",
                ),
        );
      }
    } catch {
      if (active.current)
        setMessage(
          tr(
            "Gradle の実行対象を確認できませんでした。",
            "Could not verify the Gradle test target.",
          ),
        );
    } finally {
      if (active.current) setWorking(false);
    }
  }
  const gradle = review?.gradle;

  async function checkStart(execution: string, token: string) {
    try {
      await call("cancelJavaRunReview", session, token);
      approval.current = undefined;
      const observed = await call("javaRunState", session);
      if (observed?.id === execution) report.started(active.current);
      else if (active.current) {
        returnFocus.current = true;
        setDeliveryUnknown(false);
        setReview(undefined);
        setMessage(
          tr(
            "起動は確認できませんでした。テストを選び直してください。",
            "The launch could not be confirmed. Select the test again.",
          ),
        );
      }
    } catch {
      if (active.current) {
        setDeliveryUnknown(true);
        setMessage(
          tr(
            "起動の応答が届きませんでした。実行状態を確認してください。",
            "The launch response was lost. Check the run status.",
          ),
        );
      }
    }
  }

  async function start() {
    const token = review?.approval;
    if (!token || !gradle) return;
    setWorking(true);
    setMessage("");
    try {
      if (deliveryUnknown) {
        await checkStart(gradle.execution, token);
        return;
      }
      const started = await call("startJavaRun", session, token);
      approval.current = undefined;
      if (started) report.started(active.current);
      else if (active.current) {
        returnFocus.current = true;
        setReview(undefined);
        setMessage(
          tr(
            "この承認では起動できませんでした。テストを選び直してください。",
            "This approval could not start the test. Select the test again.",
          ),
        );
      }
    } catch {
      await checkStart(gradle.execution, token);
    } finally {
      if (active.current) setWorking(false);
    }
  }
  return (
    <div className="mb-2">
      <button
        ref={button}
        type="button"
        disabled={working || report.busy || !!review}
        className="border border-grove-line px-2"
        onClick={() => void prepare()}
      >
        {tr("この Gradle テストをデバッグ", "Debug this Gradle test")}
      </button>
      {message && !review && <p role="alert">{message}</p>}
      {gradle && review && (
        <section
          ref={confirmation}
          tabIndex={-1}
          className="mt-2 rounded border border-grove-line p-2"
          aria-label={tr(
            "Gradle テストのデバッグ確認",
            "Confirm Gradle test debug",
          )}
        >
          <dl className="m-0 grid gap-1 text-xs wrap-anywhere">
            <div>
              <dt className="text-grove-dim">
                {tr("作業先・タスク", "Working directory and task")}
              </dt>
              <dd className="m-0">
                <code>
                  {gradle.directory} · {gradle.task}
                </code>
              </dd>
            </div>
            <div>
              <dt className="text-grove-dim">
                {tr("テストメソッド", "Test method")}
              </dt>
              <dd className="m-0">
                <code>
                  {gradle.className}.{gradle.method}
                </code>
              </dd>
            </div>
            <div>
              <dt className="text-grove-dim">{tr("停止行", "Breakpoint")}</dt>
              <dd className="m-0">
                <code>
                  {review.path}:{review.breakpoints[0]}
                </code>
              </dd>
            </div>
            <div>
              <dt className="text-grove-dim">Gradle</dt>
              <dd className="m-0">
                <code>{gradle.executable}</code>
              </dd>
            </div>
            <div>
              <dt className="text-grove-dim">
                {tr("JDI 用 JDK", "JDK for JDI")} {review.jdk}
              </dt>
              <dd className="m-0">
                <code>{review.executable}</code>
              </dd>
            </div>
          </dl>
          <p>
            {tr(
              "Gradle がプロジェクトの設定でテスト JVM を選び、標準の JUnit テストをユーザー権限で実行します。信頼できる Gradle 設定で使ってください。",
              "Gradle selects the test JVM from the project settings and runs the standard JUnit test with your user permissions. Use trusted Gradle build files.",
            )}
          </p>
          {message && <p role="alert">{message}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="primary"
              disabled={working || report.busy}
              onClick={() => void start()}
            >
              {deliveryUnknown
                ? tr("実行状態を確認", "Check run status")
                : tr("デバッグを開始", "Start debugging")}
            </button>
            <button type="button" disabled={working} onClick={cancel}>
              {tr("取り消す", "Cancel")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
