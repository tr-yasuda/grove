import type { Draft } from "../editor/drafts.ts";

export function canStageSavedText(
  savedText: string | undefined,
  draft: Pick<Draft, "text"> | undefined,
  editorSaved: boolean,
) {
  return editorSaved && (draft === undefined || draft.text === savedText);
}
