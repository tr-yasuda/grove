import { useState } from "react";
import type { Job } from "../../../src/modules/build/jobs.ts";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
import { tr } from "../../shared/ja.ts";
import {
  editSetup,
  resolveStep,
  restoreSetup,
  type SetupStep,
} from "./setup.ts";

function stepLabel({ command, modulePath }: SetupStep) {
  return modulePath ? `${modulePath} · ${command}` : command;
}

type Props = {
  repo: string;
  jobs: Job[];
  selected?: Job;
  select: (job: Job) => void;
};
export function SetupTemplate({ repo, jobs, selected, select }: Props) {
  const key = "grove.setup." + repo;
  const [steps, setSteps] = useState(() => restoreSetup(readPreference(key)));
  function update(step: SetupStep, action: "add" | "up" | "remove") {
    const updated = editSetup(steps, step, action);
    if (writePreference(key, updated)) setSteps(updated);
  }
  return (
    <section
      className="mb-3 border-b border-grove-line pb-2"
      aria-label={tr("セットアップ手順", "Setup steps")}
    >
      <h4>{tr("プロジェクトのセットアップ", "Project setup")}</h4>
      <small className="wrap-anywhere">{repo}</small>
      <p>
        {tr(
          "同じプロジェクトの新しいセッションでも使えます。各手順を選び、内容を確認してから実行してください。",
          "Reuse these steps in other sessions for this project. Pick a step and review it before running it.",
        )}
      </p>
      {steps.map((step, index) => {
        const job = resolveStep(step, jobs);
        return (
          <div key={step.key} className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              className="min-w-0 flex-1 text-left wrap-anywhere whitespace-normal"
              disabled={!job}
              onClick={() => {
                if (job) select(job);
              }}
            >
              {index + 1}. {stepLabel(step)}
            </button>
            <button
              type="button"
              disabled={!index}
              aria-label={tr("上へ ", "Move up ") + stepLabel(step)}
              onClick={() => update(step, "up")}
            >
              {tr("上へ", "Up")}
            </button>
            <button
              type="button"
              aria-label={tr("手順から外す ", "Remove step ") + stepLabel(step)}
              onClick={() => update(step, "remove")}
            >
              {tr("外す", "Remove")}
            </button>
            {!job && (
              <small className="w-full text-amber-300">
                {tr(
                  "タスクが消えたか定義が変わりました。手順から外し、一覧で選び直してください。",
                  "This task changed or is missing. Remove it and pick it again.",
                )}
              </small>
            )}
          </div>
        );
      })}
      {selected && !steps.some((step) => step.key === selected.key) && (
        <button
          type="button"
          className="mt-2 max-w-full wrap-anywhere whitespace-normal"
          onClick={() => update(selected, "add")}
        >
          {tr("手順に追加 ", "Add step ")}
          {stepLabel(selected)}
        </button>
      )}
    </section>
  );
}
