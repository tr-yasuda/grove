import { classifyFailedWrite } from "./writeReceipt.ts";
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
    const receipt = classifyFailedWrite(base, text, diskText);
    if (receipt === "unchanged")
      throw new UnchangedFileError(
        /\b(?:ENOSPC|EDQUOT)\b/.test(String(writeError))
          ? tr(
              "保存先の空き容量が不足しています。編集内容は残っています。空き容量を確保してから再度保存してください。",
              "Your edits are still here. Free up disk space and try saving again.",
            )
          : String(writeError),
        { cause: writeError },
      );
    if (receipt === "uncertain") throw writeError;
    const warning = tr(
      "ファイルの内容は一致していますが、永続化を確認できませんでした。",
      "The file matches your edits, but the save may not be durable.",
    );
    return `${warning} ${String(writeError)}`;
  }
}
