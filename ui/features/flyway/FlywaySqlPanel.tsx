import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FlywaySqlRequest } from "../../../src/modules/flyway/names.ts";
import type { FlywaySqlResult } from "../../../src/modules/flyway/sqlFiles.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { createFlywaySql } from "../settings/keyboard.ts";

const inputStyle =
  "mt-1 block w-full max-w-none! min-w-0 rounded border border-grove-line bg-[#101412] px-2 py-1.5";

function failureMessage(result: FlywaySqlResult | { status: "expired" }) {
  switch (result.status) {
    case "invalid":
      return tr(
        "種類に合うバージョン・説明・イベント名を入力し、命名規則を確認してください。",
        "Enter a version, description, or event name for the selected type and check the naming rules.",
      );
    case "duplicate":
      return tr(
        `既存のファイルと重複します。 ${result.path}`,
        `Conflicts with an existing file. ${result.path}`,
      );
    case "expired":
      return tr(
        "保存先を確認し直してください。",
        "Check the destination again.",
      );
    case "folderChanged":
      return tr(
        "保存先が変わりました。保存先を確認し直してください。",
        "The destination changed. Check it again.",
      );
    case "createdWithConflict":
      return tr(
        `作成中に重複するファイルが追加されました。両方のファイルを確認してください。 ${result.conflict}`,
        `A conflicting file was added during creation. Review both files. ${result.conflict}`,
      );
    case "uncertain":
      return tr(
        `作成後に保存先を確認できませんでした。再試行する前に確認してください。 ${result.path}`,
        `Could not verify the destination after creation. Check it before retrying. ${result.path}`,
      );
    case "linked":
      return tr(
        `リンク先のマイグレーションを確認できません。 ${result.path}`,
        `Could not check migrations behind a symbolic link. ${result.path}`,
      );
    case "tooBroad":
      return tr(
        "確認するファイルが多すぎます。マイグレーションを置くフォルダーを指定してください。",
        "Too many files to check. Choose the folder where your migrations are stored.",
      );
    case "unavailable":
      return tr(
        "実行が終了してから作業中のセッションで作成してください。",
        "Wait for the current run to finish and create the file in an active session.",
      );
  }
}

export function FlywaySqlPanel({
  session,
  initialFolder,
  close,
  created,
  onWriting,
  open,
}: {
  session: string;
  initialFolder: string;
  close: () => void;
  created: (path: string, open: boolean) => void;
  onWriting: (writing: boolean) => void;
  open: (path: string) => boolean;
}) {
  const active = useDialogLifetime();
  const [kind, setKind] = useState<FlywaySqlRequest["kind"]>("versioned");
  const [callbackEvents, setCallbackEvents] = useState<string[] | "error">();
  const [pending, setPending] = useState<"preview" | "create">();
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<{
    confirmation: string;
    path: string;
  }>();
  const [createdPath, setCreatedPath] = useState<string>();
  const token = confirmation?.confirmation;
  const createButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (token) createButton.current?.focus();
  }, [token]);
  useEffect(() => {
    if (!token) return;
    return () => {
      void call("cancelFlywaySqlPreview", session, token).catch(() => {});
    };
  }, [session, token]);

  async function selectKind(selected: string) {
    if (
      selected !== "versioned" &&
      selected !== "repeatable" &&
      selected !== "callback"
    )
      return;
    setKind(selected);
    if (
      selected === "callback" &&
      (!callbackEvents || callbackEvents === "error")
    ) {
      setCallbackEvents(undefined);
      try {
        const events = await call("listFlywayCallbackEvents");
        if (active.current) setCallbackEvents(events);
      } catch {
        if (active.current) setCallbackEvents("error");
      }
    }
  }

  async function preview(request: FlywaySqlRequest) {
    setPending("preview");
    setError(undefined);
    setConfirmation(undefined);
    try {
      const result = await call("previewFlywaySql", session, request);
      if (!active.current) {
        if (result.status === "ready")
          await call("cancelFlywaySqlPreview", session, result.confirmation);
        return;
      }
      if (result.status === "ready") setConfirmation(result);
      else setError(failureMessage(result));
    } catch {
      if (active.current)
        setError(
          tr(
            "保存先を確認できません。作業ツリー内の既存フォルダーを指定してください。",
            "Could not check the destination. Enter an existing worktree folder.",
          ),
        );
    } finally {
      if (active.current) setPending(undefined);
    }
  }

  async function create() {
    if (!confirmation) return;
    setPending("create");
    onWriting(true);
    setError(undefined);
    try {
      const result = await call(
        "createFlywaySql",
        session,
        confirmation.confirmation,
      );
      if (!active.current) return;
      if (
        result.status === "created" ||
        result.status === "createdWithConflict"
      ) {
        setCreatedPath(result.path);
        created(result.path, result.status === "created");
      }
      if (result.status !== "created") setError(failureMessage(result));
    } catch {
      if (active.current)
        setError(
          tr(
            `作成結果を確認できません。再試行する前に保存先を確認してください。 ${confirmation.path}`,
            `Could not confirm creation. Check the destination before retrying. ${confirmation.path}`,
          ),
        );
    } finally {
      onWriting(false);
      if (active.current) {
        setPending(undefined);
        setConfirmation(undefined);
      }
    }
  }

  return (
    <section className="dialog w-[min(540px,calc(100vw-1rem))]! min-w-0! max-h-[85vh] overflow-auto">
      <h3>{ja(createFlywaySql)}</h3>
      <form
        className="grid gap-3"
        onChange={() => {
          setConfirmation(undefined);
          setError(undefined);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || createdPath) return;
          const fields = new FormData(event.currentTarget);
          const common = {
            folder: String(fields.get("folder")),
            description: String(fields.get("description")),
            naming: {
              prefix: String(fields.get("prefix") ?? ""),
              separator: String(fields.get("separator")),
              suffixes: String(fields.get("suffixes"))
                .split(",")
                .map((suffix) => suffix.trim()),
            },
          };
          switch (kind) {
            case "versioned":
              void preview({
                ...common,
                kind,
                version: String(fields.get("version")),
              });
              break;
            case "callback":
              void preview({
                ...common,
                kind,
                event: String(fields.get("callbackEvent")),
              });
              break;
            case "repeatable":
              void preview({ ...common, kind });
              break;
          }
        }}
      >
        <fieldset
          className="m-0 grid min-w-0 gap-3 border-0 p-0"
          disabled={!!pending || !!createdPath}
        >
          <label>
            {tr("作業ツリー内のフォルダー", "Worktree folder")}
            <input
              name="folder"
              className={inputStyle}
              defaultValue={initialFolder}
              required
            />
          </label>
          <label>
            {tr("種類", "Type")}
            <select
              className={inputStyle}
              value={kind}
              onChange={(event) => void selectKind(event.target.value)}
            >
              <option value="versioned">
                {tr("バージョン付きマイグレーション", "Versioned migration")}
              </option>
              <option value="repeatable">
                {tr("反復型マイグレーション", "Repeatable migration")}
              </option>
              <option value="callback">
                {tr("SQL コールバック", "SQL callback")}
              </option>
            </select>
          </label>
          {kind === "versioned" && (
            <label>
              {tr("バージョン", "Version")}
              <input name="version" className={inputStyle} required />
            </label>
          )}
          {kind === "callback" && (
            <label>
              {tr("イベント名", "Event name")}
              <select
                name="callbackEvent"
                className={inputStyle}
                disabled={!callbackEvents || callbackEvents === "error"}
                defaultValue=""
                required
              >
                <option value="" disabled>
                  {tr("イベントを選択", "Choose an event")}
                </option>
                {Array.isArray(callbackEvents) &&
                  callbackEvents.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <label>
            {kind === "callback"
              ? tr("説明（任意）", "Description (optional)")
              : tr("説明", "Description")}
            <input
              name="description"
              className={inputStyle}
              required={kind !== "callback"}
            />
          </label>
          <details className="rounded border border-grove-line px-3 py-2">
            <summary className="cursor-pointer">
              {tr("命名規則", "Naming rules")}
            </summary>
            {kind !== "callback" && (
              <label className="mt-2 block">
                {tr("接頭辞", "Prefix")}
                <input
                  key={kind}
                  name="prefix"
                  className={inputStyle}
                  defaultValue={kind === "versioned" ? "V" : "R"}
                />
              </label>
            )}
            <label className="mt-2 block">
              {tr("区切り", "Separator")}
              <input
                name="separator"
                className={inputStyle}
                defaultValue="__"
              />
            </label>
            <label className="mt-2 block">
              {tr("拡張子（カンマ区切り）", "Extensions (comma-separated)")}
              <input
                name="suffixes"
                className={inputStyle}
                defaultValue=".sql"
              />
            </label>
          </details>
        </fieldset>
        {kind === "callback" && callbackEvents === "error" && (
          <p role="alert" className="m-0 text-[#ffd4c9]!">
            {tr(
              "イベントの一覧を読み込めませんでした。",
              "Could not load callback events.",
            )}
            <button type="button" onClick={() => void selectKind("callback")}>
              {tr("再試行", "Retry")}
            </button>
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 wrap-anywhere text-[#ffd4c9]!">
            {error}
          </p>
        )}
        {pending && <output>{tr("処理中…", "Working…")}</output>}
        {(confirmation || createdPath) && (
          <output className="grid gap-1 border border-grove-line px-3 py-2">
            <span>
              {createdPath
                ? tr("作成済み", "File created")
                : tr("保存先", "Destination")}
            </span>
            <code className="wrap-anywhere">
              {createdPath ?? confirmation?.path}
            </code>
          </output>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} disabled={pending === "create"}>
            {tr("閉じる", "Close")}
          </button>
          {createdPath ? (
            <button type="button" onClick={() => open(createdPath)}>
              {tr("開く", "Open")}
            </button>
          ) : confirmation ? (
            <button
              ref={createButton}
              type="button"
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat)
                  event.preventDefault();
              }}
              className="primary"
              onClick={() => void create()}
              disabled={!!pending}
            >
              {tr("作成して開く", "Create and open")}
            </button>
          ) : (
            <button
              type="submit"
              className="primary"
              disabled={
                !!pending ||
                (kind === "callback" && !Array.isArray(callbackEvents))
              }
            >
              {tr("保存先を確認", "Check destination")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
