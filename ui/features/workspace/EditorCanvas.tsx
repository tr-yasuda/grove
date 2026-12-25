import { lazy, Suspense } from "react";
import { call } from "../../shared/bridge.ts";
import { Check } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";
import type { useWorkspace } from "./useWorkspace.ts";

const Code = lazy(async () => {
	if (!english) await import("monaco-editor/nls/lang/ja.js");
	return { default: (await import("./Code.tsx")).Code };
});

type Canvas = ReturnType<typeof useWorkspace>["canvas"];
export function EditorCanvas({
	canvas,
	split,
}: {
	canvas: Canvas;
	split: boolean;
}) {
	const {
		id,
		current,
		preview,
		key,
		isImage,
		warning,
		setWarning,
		anchor,
		rev,
		compiled,
		dirty,
		editing,
		setPreview,
		invalidateGit,
		base,
		previous,
	} = canvas;
	return (
		<div className="canvas">
			<Suspense
				fallback={
					<div className="hint">
						{tr("エディターを開いています…", "Opening editor…")}
					</div>
				}
			>
				{current && preview?.key === key ? (
					isImage ? (
						<div className="image-preview grid h-full place-items-center overflow-auto">
							{warning || (
								<img
									className="max-h-full max-w-full object-contain"
									src={preview.after}
									alt={current}
									onError={() =>
										setWarning(
											tr(
												"画像を読み込めませんでした",
												"Could not load the image",
											),
										)
									}
								/>
							)}
						</div>
					) : (
						<Code
							revisionKey={key}
							anchor={
								anchor?.path === current && anchor.target === rev
									? anchor
									: undefined
							}
							session={id}
							key={key}
							path={current}
							before={preview.before}
							after={preview.after}
							split={split}
							onDirty={(isDirty) => {
								dirty.current = isDirty;
							}}
							onSave={
								compiled
									? undefined
									: async (text) => {
											await call("write", id, current, preview.after, text);
											setPreview((currentPreview) =>
												currentPreview?.key === key
													? { ...preview, after: text }
													: currentPreview,
											);
											invalidateGit((version) => version + 1);
										}
							}
							onComment={
								editing
									? undefined
									: (side, start, end, code, text) =>
											call("note", id, {
												path: current,
												oldPath: previous ?? current,
												side,
												start,
												end,
												code,
												text,
												base,
												target: rev,
											})
							}
						/>
					)
				) : (
					<div className="blank">
						<Check />
						{warning ||
							(current
								? tr("読み込み中…", "Loading…")
								: editing
									? tr("ファイルを選択してください", "Choose a file")
									: tr("変更はありません", "No changes to review"))}
					</div>
				)}
			</Suspense>
		</div>
	);
}
