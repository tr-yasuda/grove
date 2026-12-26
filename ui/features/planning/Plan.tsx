import { sessionContexts } from "../sessions/sessionContext.ts";
import { useEffect, useState } from "react";
import type { Session } from "../../../src/store.ts";
import type { Api } from "../../../src/service.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
type Op = Parameters<Api["plan"]>[0];
const key = "grove.plan.limit";
function initialLimit() {
  const n = Number(readPreference(key));
  return Number.isInteger(n) && n > 0 && n <= 256 ? n : 4;
}
export function Plan({
  sessions,
  id,
  navigate,
}: {
  sessions: Session[];
  id: string;
  navigate: (id: string) => void;
}) {
  const [data, setData] = useState<ReturnType<Api["plan"]>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(initialLimit);
  const draftKey = "grove.plan.draft." + id;
  const [prompt, setPrompt] = useState(() => {
    const value = readPreference(draftKey);
    return typeof value === "string" ? value : "";
  });
  const contexts = sessionContexts(sessions);
  const name = (key: string) =>
    [sessions.find((s) => s.id === key)?.name ?? key, contexts.get(key)]
      .filter(Boolean)
      .join(" · ");
  const current = data?.rows.find((r) => r.id === id);
  useEffect(() => {
    let live = true;
    void call("plan", { kind: "read", task: id })
      .then((value) => {
        if (live) setData(value);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  async function apply(op: Op) {
    setPending(true);
    setError("");
    try {
      setData(await call("plan", op));
      if (op.kind === "start" && readPreference(draftKey) === op.prompt) {
        writePreference(draftKey, "");
        setPrompt("");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="dialog flex flex-col gap-2 overflow-auto">
      <h3>
        {tr("タスクの依存関係", "Task dependencies")} · {name(id)}
      </h3>
      <p>
        {tr(
          "ビルドを含む依存先の直近の実行が成功すると、ここから依頼できます。通常の入力欄には制限がかかりません。変更の取り込みは手動です。",
          "The last run of each dependency, including builds, must succeed. This only applies here. Merge changes manually.",
        )}
      </p>
      <button
        type="button"
        disabled={pending || (!data && !error)}
        onClick={() => apply({ kind: "read", task: id })}
      >
        {tr("状態を更新", "Refresh status")}
      </button>
      {error && <output>{error}</output>}
      {current && data && (
        <>
          <label>
            {tr(
              "この画面から開始する際の並列数上限",
              "Parallel limit for starts here",
            )}{" "}
            <input
              type="number"
              min={1}
              max={256}
              value={limit || ""}
              onChange={(e) => {
                const n = Number(e.target.value);
                setLimit(n);
                if (n >= 1 && n <= 256 && Number.isInteger(n))
                  writePreference(key, n);
              }}
            />{" "}
            · {data.active} {tr("実行中", "running")}
          </label>
          {sessions
            .filter(
              (s) =>
                s.id !== id && (!s.archived || current.direct.includes(s.id)),
            )
            .map((s) => (
              <div key={s.id} className="flex gap-2">
                <label>
                  <input
                    type="checkbox"
                    checked={current.direct.includes(s.id)}
                    disabled={pending || current.busy}
                    onChange={(e) =>
                      apply({
                        kind: e.target.checked ? "link" : "unlink",
                        task: id,
                        prerequisite: s.id,
                      })
                    }
                  />{" "}
                  {name(s.id)} · {ja(s.state)}{" "}
                  {s.archived ? tr("アーカイブ", "Archived") : ""}
                </label>
                <button
                  type="button"
                  disabled={pending || !!prompt}
                  onClick={() => navigate(s.id)}
                >
                  {tr("開く", "Open")}
                </button>
              </div>
            ))}
          {current.waiting.length > 0 && (
            <p>
              {tr("依存待ち", "Waiting for")} ·{" "}
              {current.waiting.map(name).join(", ")}
            </p>
          )}
          {current.outdated.length > 0 && (
            <p>
              {tr("後から更新された依存先", "Newer activity upstream")} ·{" "}
              {current.outdated.map(name).join(", ")}
            </p>
          )}
          <textarea
            aria-label={tr("依頼内容", "Task prompt")}
            value={prompt}
            disabled={pending}
            onChange={(e) => {
              setPrompt(e.target.value);
              writePreference(draftKey, e.target.value);
            }}
            maxLength={64000}
          />
          <button
            type="button"
            disabled={
              pending ||
              current.busy ||
              !!current.waiting.length ||
              !prompt.trim() ||
              !Number.isInteger(limit) ||
              limit < 1 ||
              limit > 256 ||
              data.active >= limit
            }
            onClick={() =>
              apply({
                kind: "start",
                task: id,
                revision: current.revision,
                limit,
                prompt,
              })
            }
          >
            {tr("依存先を再確認して開始", "Recheck and start")}
          </button>
        </>
      )}
    </section>
  );
}
