import { QuintTools, type QuintWorkspace } from "../quint/QuintTools.tsx";
import type { Point } from "../../../src/store.ts";
import { CompareJobs } from "./CompareJobs.tsx";
import { CoverageReport } from "./CoverageReport.tsx";
import { XmlTestReport } from "./XmlTestReport.tsx";
import { SetupTemplate } from "./SetupTemplate.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { useEffect, useState } from "react";
import type { Job } from "../../../src/modules/build/jobs.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

export function RunTasks({
  id,
  repo,
  points,
  quint,
  busy,
  done,
}: {
  id: string;
  repo: string;
  points?: Point[];
  quint?: QuintWorkspace;
  busy: boolean;
  done: () => void;
}) {
  const active = useDialogLifetime();
  const [jobs, setJobs] = useState<Job[]>(),
    [selectedJob, setSelectedJob] = useState<Job>(),
    [error, setError] = useState("");
  useEffect(() => {
    void call("jobs", id)
      .then(setJobs)
      .catch((e) => setError(String(e)));
  }, [id]);
  return (
    <section className="dialog run-tasks max-w-[calc(100vw-1.5rem)]">
      <h3>{tr("ビルド・テスト", "Build and test")}</h3>
      <CoverageReport key={id} id={id} />
      <XmlTestReport key={`xml-report-${id}`} id={id} />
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
      {jobs && (
        <SetupTemplate
          key={repo}
          repo={repo}
          jobs={jobs}
          selected={selectedJob}
          select={setSelectedJob}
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
      {jobs?.map((job) => (
        <button
          type="button"
          className={`w-full p-[8px] ${selectedJob === job ? "selected" : ""}`}
          key={job.key}
          onClick={() => setSelectedJob(job)}
        >
          <small className="w-[100px] flex-none">{job.group}</small>
          <code>{job.command}</code>
        </button>
      ))}
      {selectedJob && (
        <div className="task-confirm mt-[10px] border-0 border-t border-solid border-grove-line pt-[10px]">
          <pre>
            {selectedJob.command}
            {selectedJob.script ? `\n${selectedJob.script}` : ""}
          </pre>
          <p>
            {tr(
              "作業ツリー内でローカルユーザーの権限で実行します。フックやビルド定義を含め、信頼できるプロジェクトでのみ実行してください。",
              "Runs locally with your user permissions. Only run trusted build files and hooks.",
            )}
          </p>
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={async () => {
              try {
                await call("run", id, "", [], selectedJob.key);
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
