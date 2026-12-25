import * as git from "../../git.ts";
import type { Note } from "./comment.ts";
export async function checkAnchors(cwd: string, notes: Note[]) {
  const changesByBase = new Map<
    string,
    Awaited<ReturnType<typeof git.changes>>
  >();
  for (const note of notes) {
    let changes = changesByBase.get(note.base);
    if (!changes) {
      changes = await git.changes(cwd, note.base, note.target);
      changesByBase.set(note.base, changes);
    }
    const change = changes.find(
      (candidate) =>
        candidate.oldPath === note.oldPath && candidate.path === note.path,
    );
    if (
      !change ||
      !["old", "new"].includes(note.side) ||
      (note.side === "old" ? change.status === "A" : change.status === "D")
    )
      throw Error("レビュー対象のファイルが差分と一致しません。");
    const original = note.side === "old";
    const code = await git.content(
      cwd,
      original ? note.base : note.target,
      original ? note.oldPath : note.path,
    );
    const lines = code.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
    const selected = lines.slice(note.start - 1, note.end).join("\n");
    const excerpt = note.code.replace(/\r\n|\r/g, "\n");
    if (
      !code ||
      !Number.isInteger(note.start) ||
      !Number.isInteger(note.end) ||
      note.start < 1 ||
      note.start > note.end ||
      note.end > lines.length ||
      (excerpt !== selected &&
        !(note.end < lines.length && excerpt === `${selected}\n`))
    )
      throw Error("レビュー対象の行とコードが差分に一致しません。");
  }
}
