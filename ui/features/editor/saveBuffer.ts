import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

// The write failed before replacing the original buffer. Undo can safely
// return to the original clean version only after this read-back succeeds.
export class UnchangedFileError extends Error {}

export async function saveBuffer(
	session: string,
	path: string,
	base: string,
	text: string,
) {
	try {
		await call("write", session, path, base, text);
	} catch (writeError) {
		// Directory sync can fail after rename. Never retry a write implicitly.
		const diskText = await call("read", session, path).catch(() => undefined);
		if (diskText === base && diskText !== text)
			throw new UnchangedFileError(String(writeError), { cause: writeError });
		if (diskText !== text) throw writeError;
		const warning = tr(
			"ファイルの内容は一致していますが、永続化を確認できませんでした。",
			"The file matches your edits, but the save may not be durable.",
		);
		return `${warning} ${String(writeError)}`;
	}
}
