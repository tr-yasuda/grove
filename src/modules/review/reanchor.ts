import type { Store, Note } from "../../store.ts";
import { assertOwner, snapshot } from "../../git.ts";
import { checkAnchors } from "./anchors.ts";

export function canReanchor(
  note: Pick<Note, "delivery" | "sent" | "target">,
  previous: string,
  target: string,
  blocked: boolean,
) {
  return (
    note.delivery === "draft" &&
    !note.sent &&
    note.target === previous &&
    target !== previous &&
    !blocked
  );
}

export async function reanchorDraft(
  store: Store,
  sessionId: string,
  noteId: string,
  previous: string,
  target: string,
  start: number,
  busy: () => boolean,
) {
  const session = store.get(sessionId);
  const draft = () => {
    const note = store
      .notes(sessionId)
      .find((candidate) => candidate.id === noteId);
    if (
      !note ||
      !canReanchor(
        note,
        previous,
        target,
        !!store.get(sessionId).archived || busy(),
      )
    )
      throw Error("この下書きは更新できません。履歴を確認してください。");
    return note;
  };
  const original = draft();
  const updated = {
    ...original,
    target,
    start,
    end: start + (original.end - original.start),
  };
  // Use separate comparisons: the base is pinned, but the target trees differ.
  const { cwd, repo } = session;
  await assertOwner(cwd, repo);
  await checkAnchors(cwd, [original]);
  await checkAnchors(cwd, [updated]);
  if ((await snapshot(cwd, repo)) !== target)
    throw Error("作業ツリーを再取得してください。");
  let movedId = "";
  store.atomic(() => {
    draft();
    // A new ID invalidates stale send/discard actions for the previous selection.
    store.discard(sessionId, noteId);
    movedId = store.note(sessionId, updated);
  });
  return movedId;
}
