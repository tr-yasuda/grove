import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { supportsTextMate } from "../editor/textMate/protocol.ts";
import {
  readTextMateSettings,
  saveTextMateSettings,
  subscribeTextMate,
  type TextMateSettingsValue,
} from "../editor/textMate/settingsStorage.ts";
import { requestTextMate } from "../editor/textMate/workerClient.ts";

export function TextMateSettings() {
  const registered = useSyncExternalStore(
    subscribeTextMate,
    readTextMateSettings,
  );
  const [candidate, setCandidate] = useState<TextMateSettingsValue>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function choose() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setChoosing(true);
    setCandidate(undefined);
    setError("");
    try {
      const bundle = await call("chooseTextMateBundle");
      if (!bundle || request.signal.aborted) return;
      const result = await requestTextMate(
        { kind: "inspect", bundle },
        request.signal,
      );
      if (request.signal.aborted) return;
      if (result.kind !== "bindings") throw Error();
      const { language } = await import("../editor/monaco.ts");
      if (request.signal.aborted) return;
      const bindings = result.bindings.filter(({ suffix }) =>
        supportsTextMate(suffix, language(`sample${suffix}`)),
      );
      if (!bindings.length) {
        setError(
          tr(
            "組み込みの文法がない拡張子を含むバンドルを選んでください。",
            "Choose a bundle with a file extension that Grove doesn't already highlight.",
          ),
        );
        return;
      }
      setCandidate({ bundle, bindings, enabled: registered?.enabled ?? true });
    } catch {
      if (!request.signal.aborted)
        setError(
          tr(
            "TextMate バンドルを読み込めませんでした。Syntaxes の文法と拡張子を確認してください。",
            "Couldn't read the TextMate bundle. Check the grammars and file extensions in Syntaxes.",
          ),
        );
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) setChoosing(false);
    }
  }

  function save(value?: TextMateSettingsValue) {
    try {
      saveTextMateSettings(value);
      setCandidate(undefined);
      setError("");
    } catch {
      setError(
        tr(
          "TextMate の設定を保存できませんでした。空き容量と権限を確認してください。",
          "Couldn't save TextMate settings. Check storage space and permissions.",
        ),
      );
    }
  }

  return (
    <section
      className="my-4 grid gap-2 border-y border-grove-line py-3"
      aria-label={tr("TextMate 構文色付け", "TextMate syntax highlighting")}
    >
      <h4 className="font-semibold">
        {tr("TextMate 構文色付け", "TextMate syntax highlighting")}
      </h4>
      {registered && (
        <div className="grid gap-2">
          <p className="wrap-anywhere">
            <strong>{registered.bundle.name}</strong> ·{" "}
            {registered.bindings.map(({ suffix }) => suffix).join(", ")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1">
              <input
                className="m-0! w-auto!"
                type="checkbox"
                checked={registered.enabled}
                disabled={choosing || !!candidate}
                onChange={(event) =>
                  save({ ...registered, enabled: event.currentTarget.checked })
                }
              />
              {tr("色付けを有効にする", "Enable highlighting")}
            </label>
            <button
              type="button"
              disabled={choosing || !!candidate}
              onClick={() => save()}
            >
              {tr("バンドルの登録を解除", "Remove bundle")}
            </button>
          </div>
        </div>
      )}
      {candidate ? (
        <div
          className="grid gap-2 rounded border border-grove-line p-2"
          aria-label={tr("登録するバンドル", "Bundle to register")}
        >
          <p className="wrap-anywhere">
            <strong>{candidate.bundle.name}</strong> ·{" "}
            {candidate.bindings.map(({ suffix }) => suffix).join(", ")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => save(candidate)}>
              {registered
                ? tr("バンドルを入れ替える", "Replace bundle")
                : tr("バンドルを登録", "Register bundle")}
            </button>
            <button
              type="button"
              onClick={() => {
                setCandidate(undefined);
                setError("");
              }}
            >
              {tr("キャンセル", "Cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="justify-self-start"
          disabled={choosing}
          onClick={() => void choose()}
        >
          {tr("TextMate バンドルを選択", "Choose TextMate bundle")}
        </button>
      )}
      {choosing && <output>{tr("文法を確認中…", "Checking grammars…")}</output>}
      {error && (
        <div role="alert" className="text-amber-200">
          {error}
        </div>
      )}
    </section>
  );
}
