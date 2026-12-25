import { english, ja, tr } from "../../shared/ja.ts";
import { type Action, chord, shortcuts } from "../search/Palette.tsx";

type Props = {
	bindings: typeof shortcuts;
	bind: (value: typeof shortcuts) => void;
	dirty: boolean;
	fail: (message: string) => void;
};
export function Settings({ bindings, bind, dirty, fail }: Props) {
	return (
		<>
			<label className="bar">
				言語 / Language
				<select
					aria-label="言語 / Language"
					className="push"
					value={english ? "en" : "ja"}
					onChange={(event) => {
						if (dirty) {
							fail(tr("先にファイルを保存してください", "Save the file first"));
							return;
						}
						localStorage.setItem("grove.locale", event.target.value);

						location.reload();
					}}
				>
					<option value="ja">日本語</option>
					<option value="en">English</option>
				</select>
			</label>
			{(Object.keys(bindings) as Action[]).map((action) => (
				<label className="bar" key={action}>
					{ja(action)}
					<input
						className="push"
						readOnly
						value={bindings[action]}
						onKeyDown={(event) => {
							if (
								["Control", "Alt", "Meta", "Shift", "Tab", "Escape"].includes(
									event.key,
								)
							)
								return;
							event.preventDefault();
							if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
							const newBinding = chord(event.nativeEvent);
							const conflict = (Object.keys(bindings) as Action[]).find(
								(otherAction) =>
									otherAction !== action &&
									bindings[otherAction] === newBinding,
							);
							if (conflict) {
								fail(
									tr("すでに割り当て済み　", "Already assigned to ") +
										ja(conflict),
								);
								return;
							}
							fail("");
							bind({ ...bindings, [action]: newBinding });
						}}
					/>
				</label>
			))}
			<button type="button" onClick={() => bind(shortcuts)}>
				{tr("初期設定に戻す", "Reset defaults")}
			</button>
		</>
	);
}
