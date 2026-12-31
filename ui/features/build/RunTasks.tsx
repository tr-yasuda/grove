import { QuintTools, type QuintWorkspace } from "../quint/QuintTools.tsx";
import type { Point } from "../../../src/store.ts";
import { CompareJobs } from "./CompareJobs.tsx";
import { CoverageReport } from "./CoverageReport.tsx";
import { GradleOperations } from "./GradleOperations.tsx";
import { PnpmAuditReport } from "./PnpmAuditReport.tsx";
import { JavaTracePaste } from "./JavaTracePaste.tsx";
import { SarifReport } from "./SarifReport.tsx";
import { XmlTestReport } from "./XmlTestReport.tsx";
import { SetupTemplate } from "./SetupTemplate.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { useEffect, useState } from "react";
import type { Job } from "../../../src/modules/build/jobs.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import {
  mavenDependencyExecutionMessage,
  mavenDependencyScopeMessage,
  mavenPomPath,
} from "./taskMessages.ts";

export function RunTasks({
  id,
  repo,
  points,
  quint,
  busy,
  done,
  gradleStarted,
}: {
  id: string;
  repo: string;
  points?: Point[];
  quint?: QuintWorkspace;
  busy: boolean;
  done: () => void;
  gradleStarted?: (close: boolean) => void;
}) {
  const active = useDialogLifetime();
  const [jobs, setJobs] = useState<Job[]>(),
    [selectedJob, setSelectedJob] = useState<Job>(),
    [modulePath, setModulePath] = useState(""),
    [karma, setKarma] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void call("jobs", id)
      .then((available) => {
        if (current) setJobs(available);
      })
      .catch((error) => {
        if (current) setError(String(error));
      });
    return () => {
      current = false;
    };
  }, [id]);
  const modules = [
    ...new Set(
      jobs?.flatMap((job) => (job.modulePath ? [job.modulePath] : [])),
    ),
  ];
  const visibleJobs = jobs?.filter(
    (job) => (job.modulePath ?? "") === modulePath,
  );
  const directoryLabel = tr("作業先", "Working directory");
  const rootLabel = tr("作業ツリーのルート", "Worktree root");
  function select(job: Job) {
    setModulePath(job.modulePath ?? "");
    setSelectedJob(job);
    setKarma(false);
  }
  return (
    <section className="dialog run-tasks max-w-[calc(100vw-1.5rem)]">
      <h3>{tr("ビルド・テスト", "Build and test")}</h3>
      <CoverageReport key={id} id={id} />
      <XmlTestReport
        key={`xml-report-${id}`}
        id={id}
        gradle={gradleStarted && { busy, started: gradleStarted }}
      />
      <JavaTracePaste key={`java-trace-${id}`} session={id} />
      <PnpmAuditReport key={`pnpm-audit-${id}`} id={id} />
      <SarifReport key={`sarif-${id}`} id={id} points={points} />
      {quint && (
        <QuintTools {...quint} id={id} repo={repo} busy={busy} done={done} />
      )}
      {error && <pre role="alert">{error}</pre>}
      {!error && !jobs && tr("実行可能なタスクを検索中…", "Looking for tasks…")}
      {jobs?.length === 0 &&
        !quint?.files.some((file) => file.endsWith(".qnt")) &&
        tr(
          "この作業ツリーのルートには対応する設定がありません。",
          "No supported build files at the worktree root.",
        )}
      {modules.length > 0 && (
        <label className="mb-3 block">
          {directoryLabel}
          <select
            className="block w-full min-w-0"
            value={modulePath}
            onChange={(event) => {
              setModulePath(event.target.value);
              setSelectedJob(undefined);
              setKarma(false);
              setError("");
            }}
          >
            <option value="">{rootLabel}</option>
            {modules.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
        </label>
      )}
      {visibleJobs?.some(({ group }) => group === "Gradle") && (
        <GradleOperations
          key={JSON.stringify([id, modulePath])}
          id={id}
          modulePath={modulePath || undefined}
          busy={busy}
          done={done}
        />
      )}
      {jobs && (
        <SetupTemplate
          key={repo}
          repo={repo}
          jobs={jobs}
          selected={selectedJob}
          select={select}
        />
      )}
      {points && (
        <CompareJobs
          source={id}
          points={points}
          selected={selectedJob}
          disabled={busy}
        />
      )}
      {visibleJobs?.length === 0 && modules.length > 0 && (
        <p>
          {tr(
            "この作業先には実行できるタスクがありません。",
            "No tasks in this directory.",
          )}
        </p>
      )}
      {visibleJobs?.map((job) => (
        <button
          type="button"
          className={`w-full p-[8px] ${selectedJob === job ? "selected" : ""} ${job.mavenDependencies ? "flex-col items-start gap-1" : ""}`}
          key={job.key}
          aria-pressed={selectedJob === job}
          onClick={() => select(job)}
        >
          <small
            className={
              job.mavenDependencies ? undefined : "w-[100px] flex-none"
            }
          >
            {job.mavenDependencies
              ? tr("Maven の依存関係", "Maven dependencies")
              : job.group}
          </small>{" "}
          <code
            className={
              job.mavenDependencies
                ? "whitespace-normal wrap-anywhere"
                : undefined
            }
          >
            {job.command}
          </code>
        </button>
      ))}
      {selectedJob && (
        <div className="task-confirm mt-[10px] border-0 border-t border-solid border-grove-line pt-[10px]">
          {modules.length > 0 && (
            <p className="wrap-anywhere">
              {directoryLabel} ·{" "}
              <code>{selectedJob.modulePath ?? rootLabel}</code>
            </p>
          )}
          {selectedJob.mavenDependencies && (
            <p className="wrap-anywhere">
              {tr("対象 POM", "Selected POM")} ·{" "}
              <code>{mavenPomPath(selectedJob.modulePath)}</code>
            </p>
          )}
          <pre className="whitespace-pre-wrap wrap-anywhere">
            {selectedJob.command}
            {selectedJob.script ? `\n${selectedJob.script}` : ""}
          </pre>
          {selectedJob.mavenDependencies ? (
            <>
              <p>{mavenDependencyScopeMessage()}</p>
              <p>{mavenDependencyExecutionMessage()}</p>
            </>
          ) : (
            <p>
              {tr(
                "作業ツリー内でローカルユーザーの権限で実行します。フックやビルド定義を含め、信頼できるプロジェクトでのみ実行してください。",
                "Runs locally with your user permissions. Only run trusted build files and hooks.",
              )}
            </p>
          )}
          {selectedJob.script !== undefined && (
            <div className="mb-3">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="m-0 size-4 flex-none p-0 accent-grove-green"
                  checked={karma}
                  onChange={(event) => setKarma(event.target.checked)}
                />
                {tr(
                  "Karma の JUnit 結果を取り込む",
                  "Collect Karma JUnit results",
                )}
              </label>
              {karma && (
                <p className="mb-0 text-xs text-grove-dim">
                  {tr(
                    "テスト名や失敗の詳細はメモリーに一時保存します。履歴には集計と結果の状態を残します。",
                    "Test names and failure details are held temporarily in memory. The history keeps the totals and result status.",
                  )}
                </p>
              )}
            </div>
          )}
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={async () => {
              try {
                if (karma) {
                  if (selectedJob.moduleVersion)
                    await call(
                      "runKarmaTask",
                      id,
                      selectedJob.key,
                      selectedJob.moduleVersion,
                    );
                  else await call("runKarmaTask", id, selectedJob.key);
                } else if (selectedJob.moduleVersion) {
                  await call(
                    "runModuleTask",
                    id,
                    selectedJob.key,
                    selectedJob.moduleVersion,
                  );
                } else {
                  await call("run", id, "", [], selectedJob.key);
                }
                if (active.current) done();
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            <Run />
            {busy
              ? tr("現在は実行できません", "Not available")
              : tr("実行する", "Run")}
          </button>
        </div>
      )}
    </section>
  );
}
