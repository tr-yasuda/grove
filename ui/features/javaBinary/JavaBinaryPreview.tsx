import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  JarClassEntry,
  JavaBinaryRequest,
} from "../../../src/modules/java/binaryContract.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, RefreshCw } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type ArchiveIndex = { entries: JarClassEntry[]; archiveVersion: string };
type ClassView = {
  mode: "source" | "bytecode";
  text: string;
  partial?: boolean;
};
const MAX_VISIBLE_ENTRIES = 100;

export function JavaBinaryPreview({
  session,
  path,
  archive,
  onOpened,
  onReload,
}: {
  session: string;
  path: string;
  archive: boolean;
  onOpened: () => void;
  onReload: () => void;
}) {
  const [index, setIndex] = useState<ArchiveIndex>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [initialClass, setInitialClass] = useState<{
    text: string;
    binaryVersion: string;
  }>();
  const [shown, setShown] = useState<ClassView>();
  const pendingRequest = useRef<string>(undefined);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const opened = useEffectEvent(onOpened);
  useEffect(() => {
    let current = true;
    const requestId = crypto.randomUUID();
    pendingRequest.current = requestId;
    void call(
      "javaBinaryView",
      session,
      path,
      archive ? { mode: "entries" } : { mode: "bytecode" },
      requestId,
    )
      .then((result) => {
        if (!current) return;
        if (result.mode === "entries") setIndex(result);
        else if (result.mode === "bytecode") setInitialClass(result);
        opened();
      })
      .catch(() => {
        if (current)
          setError(
            archive
              ? tr(
                  "JAR を読み込めませんでした。破損、容量、JDK を確認して再読み込みしてください。",
                  "Could not read the JAR. Check the archive, its size, and JDK, then reload.",
                )
              : tr(
                  "クラスを読み込めませんでした。ファイルと JDK を確認して再読み込みしてください。",
                  "Could not read the class. Check the file and JDK, then reload.",
                ),
          );
      })
      .finally(() => {
        if (pendingRequest.current === requestId)
          pendingRequest.current = undefined;
      });
    return () => {
      current = false;
      if (pendingRequest.current)
        void call(
          "cancelJavaBinaryView",
          session,
          pendingRequest.current,
        ).catch(() => {});
    };
  }, [archive, session, path]);

  const entry = index?.entries.find((item) => item.path === selected);
  const matches = index?.entries.filter(
    (item) =>
      item.path !== selected &&
      item.path.toLowerCase().includes(query.toLowerCase()),
  );
  const visibleEntries = matches?.slice(0, MAX_VISIBLE_ENTRIES);
  if (entry) visibleEntries?.unshift(entry);
  const text = shown?.text ?? initialClass?.text;
  const activeMode = shown?.mode ?? (initialClass ? "bytecode" : undefined);

  async function show(mode: "source" | "bytecode") {
    if (reading) return;
    if (mode === "bytecode" && !archive) {
      setShown(undefined);
      setError("");
      return;
    }
    const request: JavaBinaryRequest | undefined =
      index && entry
        ? {
            mode,
            archive: {
              entry: entry.path,
              archiveVersion: index.archiveVersion,
            },
          }
        : mode === "source" && initialClass
          ? { mode, classVersion: initialClass.binaryVersion }
          : undefined;
    if (!request) return;
    setReading(true);
    setError("");
    const requestId = crypto.randomUUID();
    pendingRequest.current = requestId;
    try {
      const result = await call(
        "javaBinaryView",
        session,
        path,
        request,
        requestId,
      );
      if (result.mode !== "entries") setShown(result);
    } catch {
      setShown(undefined);
      setError(
        mode === "source"
          ? tr(
              "Java を表示できませんでした。対象を再読み込みし、Vineflower 1.12.0 と GROVE_VINEFLOWER_JAR を確認してください。",
              "Could not show Java. Reload the file and check Vineflower 1.12.0 and GROVE_VINEFLOWER_JAR.",
            )
          : tr(
              "バイトコードを表示できませんでした。対象を再読み込みし、JDK を確認してください。",
              "Could not show bytecode. Reload the file and check the JDK.",
            ),
      );
    } finally {
      if (pendingRequest.current === requestId)
        pendingRequest.current = undefined;
      setReading(false);
    }
  }

  function chooseEntry(path: string) {
    setSelected(path);
    setShown(undefined);
    setError("");
  }

  return (
    <section
      aria-label={tr("Java クラスの表示", "Java class preview")}
      className="flex h-full min-w-0 flex-col overflow-hidden bg-[#121514] text-[12px] text-[#c1cec7]"
    >
      <header className="flex max-h-[60%] shrink-0 flex-col gap-2 overflow-auto border-b border-grove-line p-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <bdi className="min-w-0 font-mono wrap-anywhere">{path}</bdi>
          <button type="button" onClick={onReload} disabled={reading}>
            <RefreshCw aria-hidden="true" />
            {tr("再読み込み", "Reload")}
          </button>
        </div>
        {index && index.entries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label={tr("エントリーを絞り込む", "Filter class entries")}
              placeholder={tr("エントリーを絞り込む", "Filter class entries")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 basis-48 rounded border border-grove-line bg-[#181d19] px-2 py-1"
            />
            <label className="flex min-w-0 flex-1 basis-68 flex-wrap items-center gap-2">
              {tr("クラスのエントリー", "Class entry")}
              <span className="relative flex min-w-0 max-w-full flex-1 basis-48">
                <select
                  className="w-full min-w-0 max-w-none! appearance-none rounded border border-grove-line bg-[#181d19] py-1 pr-7 pl-2"
                  value={selected}
                  disabled={reading}
                  onChange={(event) => chooseEntry(event.target.value)}
                >
                  <option value="">
                    {tr("クラスを選択", "Choose a class")}
                  </option>
                  {visibleEntries?.map(({ path: entryPath }) => (
                    <option key={entryPath} value={entryPath}>
                      {entryPath}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2"
                />
              </span>
            </label>
          </div>
        )}
        {matches && matches.length > MAX_VISIBLE_ENTRIES && (
          <output>
            {tr(
              "目的のクラスが見つからない場合は絞り込んでください。",
              "Narrow the filter to find more classes.",
            )}
          </output>
        )}
        {entry && (
          <div className="flex flex-wrap gap-2">
            <bdi className="min-w-0 font-mono wrap-anywhere">{entry.path}</bdi>
            {entry.release !== null && (
              <span>
                {tr("リリース", "Release")} {entry.release}
              </span>
            )}
          </div>
        )}
        {(initialClass || entry) && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={activeMode === "bytecode"}
              aria-disabled={reading}
              onClick={() => void show("bytecode")}
            >
              {tr("バイトコードを表示", "Show bytecode")}
            </button>
            <button
              type="button"
              aria-pressed={activeMode === "source"}
              aria-disabled={reading}
              onClick={() => void show("source")}
            >
              {tr("Java を表示", "Show Java")}
            </button>
            {activeMode === "source" && (
              <span>
                {tr(
                  "Vineflower による復元結果・読み取り専用",
                  "Reconstructed by Vineflower · Read only",
                )}
              </span>
            )}
          </div>
        )}
        {error && (
          <div role="alert" className="wrap-anywhere text-rose-300">
            {error}
          </div>
        )}
        {reading && (
          <output>{tr("クラスを読み込んでいます…", "Reading class…")}</output>
        )}
        {shown?.partial && (
          <output>
            {tr(
              "復元できなかったメソッドを含みます。",
              "Some methods could not be reconstructed.",
            )}
          </output>
        )}
      </header>
      {text !== undefined ? (
        <pre
          aria-label={tr("クラスの内容", "Class contents")}
          className="m-0 min-h-0 min-w-0 flex-1 overflow-auto p-3 font-mono leading-relaxed"
        >
          <code>{text}</code>
        </pre>
      ) : (
        <output className="min-h-0 flex-1 p-3">
          {index
            ? index.entries.length === 0
              ? tr("クラスがありません。", "No classes found.")
              : tr(
                  "エントリーと表示形式を選んでください。",
                  "Choose a class entry and view.",
                )
            : !error &&
              (archive
                ? tr("JAR を読み込んでいます…", "Reading JAR…")
                : tr("クラスを読み込んでいます…", "Reading class…"))}
        </output>
      )}
    </section>
  );
}
