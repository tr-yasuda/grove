import { useState } from "react";
import { call } from "../../shared/bridge.ts";
import { FolderOpen } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type Props = {
	id: string;
	modal: string;
	initialRepo: string;
	initialName: string;
	close: () => void;
	created: (id: string) => void;
};
export function SessionForm({
	id,
	modal,
	initialRepo,
	initialName,
	close,
	created,
}: Props) {
	const [repo, setRepository] = useState(initialRepo);
	const [name, setName] = useState(initialName);
	const [busy, setBusy] = useState(false);
	return (
		<form
			onSubmit={async (event) => {
				event.preventDefault();
				if (busy) return;
				setBusy(true);
				try {
					if (modal === "Rename") {
						await call("rename", id, name);
						close();
					} else {
						const newSession = await call("create", repo, name);
						created(newSession.id);
					}
				} finally {
					setBusy(false);
				}
			}}
		>
			{modal === "New session" && (
				<>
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
							onChange={(event) => setRepository(event.target.value)}
						/>
						<button
							type="button"
							onClick={async () =>
								setRepository((await call("choose")) || repo)
							}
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
				placeholder={tr("任意", "Optional")}
				onChange={(event) => setName(event.target.value)}
			/>
			{modal === "New session" && (
				<p>
					{tr(
						"信頼できるリポジトリを選択してください。HEAD から専用の作業ツリーを作成します。無視対象を除く未追跡ファイルも履歴に残ります。",
						"Choose a trusted repository. Grove creates a worktree from HEAD. History includes untracked files unless Git ignores them.",
					)}
				</p>
			)}
			<div className="bar">
				<button type="button" onClick={() => close()}>
					{tr("キャンセル", "Cancel")}
				</button>
				<button
					type="submit"
					className="primary push"
					disabled={busy}
					data-testid="create"
				>
					{busy
						? tr("処理中…", "Opening…")
						: modal === "Rename"
							? tr("保存", "Save")
							: tr("セッションを作成", "Create session")}
				</button>
			</div>
		</form>
	);
}
