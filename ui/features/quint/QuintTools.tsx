import { useMemo, useState } from "react";
import type { Entry } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { JobResultView } from "../build/JobResultView.tsx";
import { restoreLinks, updateLinks, type SpecLink } from "./links.ts";

export type QuintWorkspace = {
  files: string[];
  current?: string;
  open: (path: string) => void;
  events: Entry[];
  observed: string;
};
type Props = QuintWorkspace & {
  id: string;
  repo: string;
  busy: boolean;
  done: () => void;
};
type Check = Awaited<ReturnType<typeof call<"quintChecks">>>[number];

export function QuintTools(props: Props) {
  const { files, current } = props;
  const models = useMemo(
    () => files.filter((path) => path.endsWith(".qnt")),
    [files],
  );
  const [selection, setSelection] = useState(current);
  const path = selection && models.includes(selection) ? selection : models[0];
  const [expanded, setExpanded] = useState(false);
  if (!path) return null;
  return (
    <section className="mb-2 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {tr("Quint の仕様と実装", "Quint specs and code")} · {models.length}
      </button>
      {expanded && (
        <>
          <select
            className="my-2 max-w-full"
            aria-label={tr("Quint 定義", "Quint spec")}
            value={path}
            onChange={(e) => setSelection(e.target.value)}
          >
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
          <Definition
            key={JSON.stringify([props.id, path])}
            {...props}
            path={path}
          />
        </>
      )}
    </section>
  );
}

function Definition({
  id,
  repo,
  path,
  files,
  events,
  observed,
  open,
  busy,
  done,
}: Props & { path: string }) {
  const key = "grove.quint." + JSON.stringify([repo, path]);
  const active = useDialogLifetime();
  const [links, setLinks] = useState(() => restoreLinks(readPreference(key)));
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<SpecLink["role"]>("implementation");
  const [invariant, setInvariant] = useState("safe");
  const [choice, setChoice] = useState<Check>();
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState("");
  // Limit DOM rows, not the search domain. Narrow the path to find more files.
  const candidates = useMemo(() => {
    const matches: string[] = [];
    if (!query) return matches;
    for (const file of files) {
      if (file !== path && file.includes(query)) matches.push(file);
      if (matches.length === 8) break;
    }
    return matches;
  }, [files, path, query]);
  function edit(link: SpecLink, remove: boolean) {
    const next = updateLinks(links, link, remove);
    if (writePreference(key, next)) {
      setLinks(next);
      setQuery("");
    }
  }
  async function prepare(mode: Check["mode"]) {
    setWaiting(true);
    setChoice(undefined);
    setFailure("");
    try {
      const checks = await call(
        "quintChecks",
        id,
        path,
        mode === "run" ? invariant : "safe",
      );
      setChoice(checks.find((job) => job.mode === mode));
    } catch (error) {
      setFailure(String(error));
    } finally {
      setWaiting(false);
    }
  }
  async function confirm() {
    if (!choice || busy || waiting) return;
    setWaiting(true);
    try {
      await call("run", id, "", [], choice.key);
      if (active.current) done();
    } catch (error) {
      setFailure(String(error));
      setChoice(undefined);
    } finally {
      setWaiting(false);
    }
  }
  const latest = events.findLast(
    (event) => event.jobResult?.quint?.path === path,
  );
  const result = latest?.jobResult;
  const label = (kind: SpecLink["role"]) =>
    kind === "test" ? tr("テスト", "Test") : tr("実装", "Code");
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      <button type="button" onClick={() => open(path)}>
        {tr("定義を開く", "Open spec")}
      </button>
      <small>
        {tr(
          "このリポジトリの他のセッションでも対応関係を共有します。",
          "Links are shared across sessions for this repository.",
        )}
      </small>
      {links.map((link) => {
        const missing = !files.includes(link.path);
        return (
          <div
            className="bar flex-wrap"
            key={JSON.stringify([link.role, link.path])}
          >
            {label(link.role)}
            <button
              type="button"
              className="wrap-anywhere whitespace-normal"
              disabled={missing}
              onClick={() => open(link.path)}
            >
              {link.path}
            </button>
            {missing && (
              <span className="text-amber-300">
                {tr("見つかりません", "Missing")}
              </span>
            )}
            <button
              type="button"
              aria-label={
                tr("対応を解除 ", "Unlink ") +
                label(link.role) +
                " " +
                link.path
              }
              onClick={() => edit(link, true)}
            >
              {tr("解除", "Unlink")}
            </button>
          </div>
        );
      })}
      <div className="bar flex-wrap">
        <select
          aria-label={tr("対応先の種類", "Link type")}
          value={role}
          onChange={(event) =>
            setRole(event.target.value === "test" ? "test" : "implementation")
          }
        >
          <option value="implementation">{label("implementation")}</option>
          <option value="test">{label("test")}</option>
        </select>
        <input
          aria-label={tr("対応先のパスを検索", "Find a file to link")}
          placeholder={tr("対応先のパスを検索", "Find a file to link")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {candidates.map((file) => (
        <button
          type="button"
          key={file}
          onClick={() => edit({ role, path: file }, false)}
        >
          {tr("紐付ける ", "Link ")}
          {file}
        </button>
      ))}
      {query && !candidates.length && (
        <small>
          {tr("該当するファイルはありません。", "No matching files.")}
        </small>
      )}
      <div className="bar flex-wrap">
        <button
          type="button"
          disabled={busy || waiting}
          onClick={() => prepare("typecheck")}
        >
          {tr("型検査", "Typecheck")}
        </button>
        <button
          type="button"
          disabled={busy || waiting}
          onClick={() => prepare("test")}
        >
          quint test
        </button>
        <input
          aria-label={tr("不変条件名", "Invariant name")}
          className="w-28"
          value={invariant}
          disabled={waiting}
          onChange={(e) => {
            setChoice(undefined);
            setInvariant(e.target.value);
          }}
        />
        <button
          type="button"
          disabled={busy || waiting || !invariant}
          onClick={() => prepare("run")}
        >
          quint run
        </button>
      </div>
      {choice && (
        <>
          <pre className="whitespace-pre-wrap wrap-anywhere">
            {choice.command}
          </pre>
          <p>
            {tr(
              "保存済みのファイルをローカル権限で検査します。信頼するプロジェクトでのみ実行してください。",
              "Checks saved files with your local permissions. Only run trusted projects.",
            )}
          </p>
          {choice.mode === "run" && (
            <small>
              {tr(
                "init と step による有限回のシミュレーションです。",
                "Runs a bounded simulation using init and step.",
              )}
            </small>
          )}
          <button type="button" disabled={busy || waiting} onClick={confirm}>
            {tr("Quint を実行", "Run Quint")}
          </button>
        </>
      )}
      {failure && (
        <p role="alert" className="wrap-anywhere">
          {failure}
        </p>
      )}
      {result && (
        <>
          <strong>
            {tr("表示中の履歴で最後の検査", "Last check in this history page")}
          </strong>
          <JobResultView
            key={latest?.seq}
            result={result}
            session={id}
            observed={observed}
          />
        </>
      )}
    </div>
  );
}
