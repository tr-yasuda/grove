import type { Session } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { short } from "../../shared/common.tsx";
import { Archive, Pencil, Plus } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

type Props = {
	sessions: Session[];
	id: string;
	archive: boolean;
	showArchive: (archived: boolean) => void;
	navigate: (id: string) => void;
	create: () => void;
	rename: (name: string) => void;
};
export function SessionList({
	sessions,
	id,
	archive,
	showArchive,
	navigate,
	create,
	rename,
}: Props) {
	const selectedSession = sessions.find((session) => session.id === id);
	const active =
		selectedSession?.state === "running" ||
		selectedSession?.state === "waiting";
	return (
		<>
			<div className="bar caption">
				{archive ? tr("アーカイブ", "Archive") : tr("セッション", "Sessions")}
				<div className="push" />
				<button
					type="button"
					title={
						archive
							? tr("セッションに戻る", "Show sessions")
							: tr("アーカイブを表示", "Show archive")
					}
					onClick={() => showArchive(!archive)}
				>
					<Archive />
				</button>
				<button type="button" title={ja("New session")} onClick={create}>
					<Plus />
				</button>
			</div>
			<section
				className="sessions h-[37%] px-[6px]"
				aria-label={tr("セッション一覧", "Session list")}
			>
				{sessions
					.filter((session) => !!session.archived === archive)
					.map((session) => (
						<button
							type="button"
							key={session.id}
							className={session.id === id ? "selected" : ""}
							onClick={() => navigate(session.id)}
							title={session.cwd}
							aria-current={session.id === id ? "true" : undefined}
						>
							<i className={session.state} />
							<span className="ellipsis">
								{session.name}
								<small>
									{short(session.repo)} · {ja(session.state)}
								</small>
							</span>
						</button>
					))}
			</section>
			{selectedSession && (
				<div className="bar manage">
					<button
						type="button"
						onClick={() => {
							rename(selectedSession.name);
						}}
					>
						<Pencil />
						{tr("名前を変更", "Rename")}
					</button>
					<button
						type="button"
						disabled={active}
						onClick={() => {
							void call("archive", id, !selectedSession.archived);
							showArchive(!selectedSession.archived);
						}}
					>
						<Archive />
						{selectedSession.archived
							? tr("復元", "Restore")
							: tr("アーカイブ", "Archive")}
					</button>
				</div>
			)}
		</>
	);
}
