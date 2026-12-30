import { useEffect, useState } from "react";
import type {
  RunningProgram,
  RunningProgramDetails,
} from "../../../src/modules/runningPrograms/summary.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronRight, RefreshCw } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";
import { runningProgramsCommand } from "../settings/keyboard.ts";

const phaseLabels: Record<RunningProgramDetails["phase"], string> = {
  starting: tr("起動中", "Starting"),
  compiling: tr("コンパイル中", "Compiling"),
  connecting: tr("テスト JVM を起動中", "Starting the test JVM"),
  running: tr("実行中", "Running"),
  paused: tr("一時停止中", "Paused"),
  moving: tr("再開処理中", "Resuming"),
  stopping: tr("停止処理中", "Stopping"),
};

const runnerLabels: Record<RunningProgramDetails["runner"], string> = {
  node: "Node.js",
  shell: tr("シェル", "Shell"),
  groovy: "Groovy",
  java: "Java",
  gradle: tr("Gradle テスト", "Gradle test"),
};

function runnerLabel({ mode, runner }: RunningProgram) {
  const name = runnerLabels[runner];
  if (mode === "debug") return tr(`${name} デバッグ`, `${name} debug`);
  if (mode === "cpu") return tr(`${name} CPU 計測`, `${name} CPU profiling`);
  return name;
}

export function RunningPrograms({
  open,
}: {
  open: (
    program: RunningProgram,
    report: (message: string) => void,
  ) => Promise<void>;
}) {
  const [programs, setPrograms] = useState<RunningProgram[]>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const busy = loading || opening;
  useEffect(() => {
    let live = true;
    void call("runningPrograms")
      .then((current) => {
        if (live) setPrograms(current);
      })
      .catch(() => {
        if (live)
          setError(
            tr(
              "実行中のプログラムを取得できませんでした。再読み込みしてください。",
              "Could not read the running programs. Reload the list.",
            ),
          );
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [revision]);

  function reload() {
    if (busy) return;
    setError("");
    setLoading(true);
    setRevision((previous) => previous + 1);
  }

  async function choose(program: RunningProgram) {
    if (busy) return;
    setError("");
    setOpening(true);
    try {
      await open(program, setError);
    } finally {
      setOpening(false);
    }
  }

  return (
    <section className="palette max-w-[620px]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-grove-line px-4 py-3">
        <h3 className="m-0 text-sm font-medium">
          {ja(runningProgramsCommand)}
        </h3>
        <button
          type="button"
          data-dialog-initial-focus
          aria-disabled={busy || undefined}
          onClick={reload}
        >
          <RefreshCw aria-hidden="true" />
          {tr("再読み込み", "Reload")}
        </button>
      </header>
      {error && (
        <p
          role="alert"
          className="m-0 border-b border-grove-line px-4 py-2 text-sm text-[#ffd7ce] wrap-anywhere"
        >
          {error}
        </p>
      )}
      {loading && (
        <output className="block px-4 py-2 text-sm text-grove-dim">
          {tr("実行中のプログラムを読み込み中…", "Loading running programs…")}
        </output>
      )}
      {opening && (
        <output className="block px-4 py-2 text-sm text-grove-dim">
          {tr("実行状態を照合中…", "Checking the selected run…")}
        </output>
      )}
      {programs?.length ? (
        <ul className="results m-0 list-none" aria-busy={busy}>
          {programs.map((program) => (
            <li key={program.executionId}>
              <button
                type="button"
                aria-disabled={busy || undefined}
                className="flex items-center gap-2 text-left whitespace-normal"
                onClick={() => void choose(program)}
              >
                <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <strong className="min-w-0">{program.sessionName}</strong>
                    <span className="text-xs text-grove-dim">
                      {phaseLabels[program.phase]}
                    </span>
                  </span>
                  <span>
                    {runnerLabel(program)} ·{" "}
                    <code>{program.gradle?.test ?? program.path}</code>
                  </span>
                  {program.gradle && (
                    <span className="text-xs text-grove-dim">
                      <code>{program.path}</code> ·{" "}
                      <code>{program.gradle.task}</code>
                    </span>
                  )}
                  <code className="text-xs text-grove-dim">
                    {program.worktree}
                  </code>
                </span>
                <ChevronRight aria-hidden="true" className="shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !loading &&
        !error && (
          <output className="block px-4 py-4 text-sm text-grove-dim">
            {tr("実行中のプログラムはありません。", "No programs are running.")}
          </output>
        )
      )}
    </section>
  );
}
