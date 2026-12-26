import { useState, type MouseEvent } from "react";
import type { Note } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

// Search whole lines, including overlapping matches. Repeated excerpts require
// a line number chosen by the reviewer, even if one is at the original line.
export function suggestLine(content: string, code: string) {
  const haystack = "\n" + content + "\n";
  const needle = "\n" + code + "\n";
  const offset = haystack.indexOf(needle);
  if (offset < 0) return "missing";
  if (haystack.indexOf(needle, offset + 1) >= 0) return "ambiguous";
  return content.slice(0, offset).split("\n").length;
}

type Candidate = {
  lines: string[];
  suggested: number | "ambiguous" | "missing";
};
type Props = {
  note: Note;
  target: string;
  disabled: boolean;
  followMove?: (response: Promise<string>) => void;
};

export function Reanchor({ note, target, disabled, followMove }: Props) {
  const [candidate, setCandidate] = useState<Candidate>();
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const excerpt = note.code.replace(/\r\n|\r/g, "\n");
  // Older clients included the separator after the selected final line.
  const trailingSeparator =
    excerpt.endsWith("\n") &&
    excerpt.split("\n").length === note.end - note.start + 2;
  const code = trailingSeparator ? excerpt.slice(0, -1) : excerpt;
  async function preview() {
    setFailed(false);
    setBusy(true);
    try {
      const changes = await call("changes", note.sid, note.base, target);
      if (
        !changes.some(
          (change) =>
            change.path === note.path &&
            change.oldPath === note.oldPath &&
            change.status !== (note.side === "old" ? "A" : "D"),
        )
      ) {
        setCandidate({ lines: [], suggested: "missing" });
        return;
      }
      const diff = await call(
        "diff",
        note.sid,
        note.base,
        target,
        note.path,
        note.oldPath,
      );
      const content = (note.side === "old" ? diff.before : diff.after)
        .replace(/^\uFEFF/, "")
        .replace(/\r\n|\r/g, "\n");
      const suggested = content ? suggestLine(content, code) : "missing";
      setCandidate({ lines: content.split("\n"), suggested });
      setLine(typeof suggested === "number" ? String(suggested) : "");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const start = Number(line);
  const end = start + note.end - note.start;
  const valid =
    candidate &&
    candidate.suggested !== "missing" &&
    Number.isSafeInteger(start) &&
    start > 0 &&
    end <= candidate.lines.length &&
    (!trailingSeparator || end < candidate.lines.length) &&
    candidate.lines.slice(start - 1, end).join("\n") === code;
  async function apply(event: MouseEvent<HTMLButtonElement>) {
    if (disabled || busy || !valid) return;
    setBusy(true);
    setFailed(false);
    try {
      const response = call(
        "reanchor",
        note.sid,
        note.id,
        note.target,
        target,
        start,
      );
      if (event.currentTarget === document.activeElement)
        followMove?.(response);
      await response;
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        aria-expanded={!!candidate}
        disabled={disabled || busy}
        onClick={() => {
          if (!candidate) return preview();
          setFailed(false);
          setCandidate(undefined);
        }}
      >
        {candidate
          ? tr("閉じる", "Close")
          : tr("引き継ぎを確認", "Preview new location")}
      </button>
      {candidate && (
        <div className="grid gap-1">
          <small>
            {tr("旧版", "Previous")} · {note.start}–{note.end}
          </small>
          <pre className="max-h-36 overflow-auto">{code}</pre>
          {candidate.suggested === "missing" ? (
            <p>
              {tr(
                "最新の差分に同じ抜粋がありません。指摘がまだ必要か確認してください。",
                "No match in the current diff. Check if the comment still applies.",
              )}
            </p>
          ) : (
            <>
              {candidate.suggested === "ambiguous" && (
                <p>
                  {tr(
                    "同じ抜粋が複数あります。引き継ぐ行を指定してください。",
                    "Multiple matches. Choose a line.",
                  )}
                </p>
              )}
              <label>
                {tr("引き継ぎ先の開始行", "New start line")}
                <input
                  className="ml-2 w-24 bg-black/30 p-1"
                  type="number"
                  min={1}
                  max={candidate.lines.length}
                  disabled={busy}
                  value={line}
                  onChange={(event) => setLine(event.target.value)}
                />
              </label>
              {valid ? (
                <>
                  <small>
                    {tr("最新", "Current")} · {target.slice(0, 8)} · {start}–
                    {end}
                  </small>
                  <pre className="max-h-36 overflow-auto">
                    {candidate.lines
                      .slice(Math.max(0, start - 2), start - 1)
                      .map((context) => context + "\n")}
                    <strong className="text-emerald-300">{code}</strong>
                    {end < candidate.lines.length
                      ? "\n" + candidate.lines[end]
                      : ""}
                  </pre>
                </>
              ) : (
                line && (
                  <p>{tr("抜粋が一致しません。", "Excerpt doesn't match.")}</p>
                )
              )}
              <button
                type="button"
                disabled={!valid || disabled || busy}
                onClick={apply}
              >
                {tr("この位置に引き継ぐ", "Move draft here")}
              </button>
            </>
          )}
        </div>
      )}
      {failed && (
        <p role="alert">
          {tr(
            "引き継ぎを確認できません。変更を再読み込みして下書きを確認してください。",
            "Couldn't verify the move. Refresh changes and check the draft.",
          )}
        </p>
      )}
    </>
  );
}
