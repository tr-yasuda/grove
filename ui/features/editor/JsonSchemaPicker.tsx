import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { Palette } from "../search/Palette.tsx";
import { goToFile, isCompositionKey, shortcuts } from "../settings/keyboard.ts";
import { editorError } from "./editorStyles.ts";

const MAX_JSON_SCHEMA_BYTES = 512 * 1024;

type Props = {
  session: string;
  path: string;
  current?: string;
  files?: readonly string[];
  choose: (schema: { path: string; text: string } | undefined) => void;
  close: () => void;
};

function isSchemaPath(candidate: string, documentPath: string) {
  return (
    candidate !== documentPath &&
    /\.json$/i.test(candidate) &&
    !candidate.includes("\0") &&
    candidate
      .split("/")
      .every(
        (part) =>
          part !== "" &&
          part !== "." &&
          part !== ".." &&
          !/^\.git$/i.test(part),
      )
  );
}

export function JsonSchemaPicker(props: Props) {
  return (
    <JsonSchemaPickerDialog
      key={JSON.stringify([props.session, props.path])}
      {...props}
    />
  );
}

function JsonSchemaPickerDialog({
  session,
  path,
  current,
  files,
  choose,
  close,
}: Props) {
  const title = tr("JSON スキーマ", "JSON Schema");
  const inputId = useId();
  const [candidate, setCandidate] = useState("");
  const candidates = useMemo(
    () => files?.filter((target) => isSchemaPath(target, path)),
    [files, path],
  );
  const [manual, setManual] = useState(false);
  const searchCandidates = manual ? undefined : candidates;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (manual) input.current?.focus();
  }, [manual]);
  const canApply = isSchemaPath(candidate, path);

  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState<string>();
  const pending = useRef<symbol | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      pending.current = undefined;
    },
    [],
  );

  function dismiss() {
    pending.current = undefined;
    close();
  }

  async function apply(target: string) {
    if (!isSchemaPath(target, path) || pending.current !== undefined) return;
    const request = Symbol();
    pending.current = request;
    setFailed(false);
    setReading(target);

    let text: string | undefined;
    try {
      text = await call("read", session, target, MAX_JSON_SCHEMA_BYTES);
    } catch {
      text = undefined;
    }
    if (pending.current !== request) return;
    pending.current = undefined;
    setReading(undefined);
    if (text === undefined) {
      setFailed(true);
      return;
    }
    choose({ path: target, text });
    close();
  }

  return (
    <Modal title={title} close={dismiss}>
      <section
        className="relative flex max-h-[78vh] w-[min(680px,94vw)] min-w-0 flex-col gap-2 overflow-y-auto rounded border border-grove-line bg-grove-panel p-3"
        onKeyDownCapture={(event) => {
          if (event.key === "Escape" && isCompositionKey(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        <h2 className="m-0 text-sm font-semibold">{title}</h2>
        <p className="m-0 text-sm text-grove-dim">
          {tr(
            "保存済みのスキーマを読み込みます。参照はスキーマ内に限ります。",
            "Grove uses the saved schema and resolves references within that schema.",
          )}
        </p>
        {current && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 wrap-anywhere">
              {tr("適用中", "Applied")} · <bdi dir="ltr">{current}</bdi>
            </span>
            <button
              type="button"
              disabled={reading !== undefined}
              onClick={() => void apply(current)}
            >
              {tr("再読み込み", "Reload")}
            </button>
            <button
              type="button"
              disabled={reading !== undefined}
              onClick={() => {
                if (pending.current !== undefined) return;
                choose(undefined);
                close();
              }}
            >
              {tr("解除", "Detach")}
            </button>
          </div>
        )}
        {searchCandidates?.length ? (
          <Palette
            mode={goToFile}
            title={tr("スキーマファイルを選ぶ", "Choose a schema file")}
            className="min-h-0 w-full shadow-none"
            worktreeFiles={searchCandidates}
            sessions={[]}
            bindings={shortcuts}
            select={(result) => {
              if (searchCandidates.includes(result.label))
                void apply(result.label);
            }}
          />
        ) : (
          <>
            <label htmlFor={inputId}>
              {tr("スキーマファイルの相対パス", "Schema file relative path")}
            </label>
            <input
              ref={input}
              id={inputId}
              className="min-w-0"
              value={candidate}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setCandidate(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  isCompositionKey(event.nativeEvent)
                )
                  return;
                event.preventDefault();
                void apply(candidate);
              }}
            />
          </>
        )}
        {reading !== undefined && (
          <output className="wrap-anywhere text-grove-dim">
            {tr("読み込み中", "Reading")} · <bdi dir="ltr">{reading}</bdi>
          </output>
        )}
        {failed && (
          <div role="alert" className={editorError}>
            {tr(
              "スキーマを読み込めませんでした。作業ツリー内にある 512 KiB 以下の UTF-8 JSON ファイルを確認してください。",
              "Could not read the schema. Check that it is a UTF-8 JSON file up to 512 KiB in the worktree.",
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {!!candidates?.length && (
            <button
              type="button"
              disabled={reading !== undefined}
              onClick={() => {
                setFailed(false);
                setManual(!manual);
              }}
            >
              {manual
                ? tr("候補を検索", "Search files")
                : tr("パスを入力", "Enter path")}
            </button>
          )}
          {!searchCandidates?.length && (
            <button
              type="button"
              disabled={!canApply || reading !== undefined}
              onClick={() => void apply(candidate)}
            >
              {tr("適用", "Apply")}
            </button>
          )}
          <button type="button" onClick={dismiss}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
