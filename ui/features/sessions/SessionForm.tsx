import { ForkSelector, type ForkSource } from "./ForkSelector.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { useState } from "react";
import { call } from "../../shared/bridge.ts";
import { FolderOpen } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type Props = {
  source?: ForkSource;
  id: string;
  modal: string;
  initialRepo: string;
  initialName: string;
  close: () => void;
  created: (id: string) => void;
  refreshPending?: () => void;
};
export function SessionForm({
  id,
  modal,
  source,
  initialRepo,
  initialName,
  close,
  created,
  refreshPending,
}: Props) {
  const [tree, selectTree] = useState("");
  const [provider, setProvider] = useState<"codex" | "claude">("codex");
  const [repo, setRepository] = useState(initialRepo);
  const [name, setName] = useState(initialName);
  const active = useDialogLifetime();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  async function chooseRepository() {
    if (choosing || busy) return;
    setChoosing(true);
    setError("");
    try {
      const selected = await call("choose");
      if (active.current && selected) setRepository(selected);
    } catch (error) {
      if (active.current) setError(String(error));
    } finally {
      if (active.current) setChoosing(false);
    }
  }
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || choosing) return;
        setBusy(true);
        setError("");
        try {
          if (modal === "Rename") {
            await call("rename", id, name);
            if (active.current) close();
          } else {
            const newSession = tree
              ? await call("forkSession", id, tree, name)
              : await call("create", repo, name, provider);
            if (active.current) created(newSession.id);
          }
        } catch (error) {
          if (active.current) setError(String(error));
        } finally {
          if (modal === "New session") refreshPending?.();
          if (active.current) setBusy(false);
        }
      }}
    >
      {modal === "New session" && source && source.points.length > 0 && (
        <ForkSelector
          source={source}
          tree={tree}
          select={selectTree}
          busy={busy || choosing}
        />
      )}
      {modal === "New session" && !tree && (
        <>
          <div className="bar mb-3">
            <label htmlFor="provider">{tr("エージェント", "Agent")}</label>
            <select
              id="provider"
              value={provider}
              disabled={busy || choosing}
              onChange={(event) =>
                setProvider(
                  event.target.value === "claude" ? "claude" : "codex",
                )
              }
            >
              <option value="codex">Codex</option>
              <option value="claude">Claude Code</option>
            </select>
          </div>
          {provider === "claude" && (
            <p>
              {tr(
                "Claude Code のログインを使います。API キーなど別の認証を検出した場合は送信しません。",
                "Uses your Claude Code sign-in. Grove won’t send if it detects an API key or another authentication method.",
              )}
            </p>
          )}
          <label htmlFor="repository">
            {tr("Git リポジトリ", "Git repository")}
          </label>
          <div className="bar">
            <input
              id="repository"
              required
              autoFocus
              data-testid="repo"
              placeholder="/path/to/repository"
              value={repo}
              readOnly={busy || choosing}
              onChange={(event) => setRepository(event.target.value)}
            />
            <button
              type="button"
              disabled={choosing || busy}
              onClick={chooseRepository}
            >
              <FolderOpen />
              {tr("参照", "Browse")}
            </button>
          </div>
        </>
      )}
      <label htmlFor="sessionName">{tr("セッション名", "Session name")}</label>
      <input
        id="sessionName"
        autoFocus={modal === "Rename"}
        value={name}
        readOnly={busy}
        placeholder={tr("任意", "Optional")}
        onChange={(event) => setName(event.target.value)}
      />
      {modal === "New session" && !tree && (
        <p>
          {tr(
            "信頼できるリポジトリを選択してください。HEAD から専用の作業ツリーを作成します。無視対象を除く未追跡ファイルも履歴に残ります。",
            "Choose a trusted repository. Grove creates a worktree from HEAD. History includes untracked files unless Git ignores them.",
          )}
        </p>
      )}
      {error && (
        <pre className="whitespace-pre-wrap wrap-anywhere" role="alert">
          {error}
        </pre>
      )}
      <div className="bar">
        <button type="button" onClick={() => close()}>
          {busy ? tr("閉じる", "Close") : tr("キャンセル", "Cancel")}
        </button>
        <button
          type="submit"
          className="primary push"
          disabled={busy || choosing}
          data-testid="create"
        >
          {busy
            ? tr("処理中…", "Opening…")
            : modal === "Rename"
              ? tr("保存", "Save")
              : tree
                ? tr("分岐して作成", "Fork session")
                : tr("セッションを作成", "Create session")}
        </button>
      </div>
    </form>
  );
}
