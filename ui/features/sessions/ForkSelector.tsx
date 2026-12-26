import type { Point } from "../../../src/store.ts";
import { clock } from "../../shared/common.tsx";
import { ja, tr } from "../../shared/ja.ts";

export type ForkSource = { name: string; repo: string; points: Point[] };
const SHORT_REVISION_LENGTH = 10;
export function ForkSelector({
  source,
  tree,
  select,
  busy,
}: {
  source: ForkSource;
  tree: string;
  select: (tree: string) => void;
  busy: boolean;
}) {
  // A tree can have many before/after checkpoints. Show its newest label.
  const seen = new Set<string>();
  const points = source.points.filter(
    (point) => !seen.has(point.rev) && seen.add(point.rev),
  );
  return (
    <>
      <label htmlFor="fork-source">{tr("開始地点", "Start from")}</label>
      <select
        id="fork-source"
        className="w-full"
        value={tree}
        disabled={busy}
        onChange={(event) => select(event.target.value)}
      >
        <option value="">{tr("リポジトリの HEAD", "Repository HEAD")}</option>
        <optgroup label={source.name}>
          {points.map((point) => (
            <option key={point.rev} value={point.rev}>
              {ja(point.label)} · {clock(point.time)} ·{" "}
              {point.rev.slice(0, SHORT_REVISION_LENGTH)}
            </option>
          ))}
        </optgroup>
      </select>
      {tree && (
        <div className="wrap-anywhere">
          <strong>{source.name}</strong> · {source.repo}
          <div>
            <code>{tree}</code>
          </div>
          <p>
            {tr(
              "この版を元セッションの基準コミットの子としてローカルにコミットし、別のブランチと作業ツリーを作ります。記録済みの未追跡ファイルもコミットされます。共有前に秘密情報がないか確認してください。",
              "Grove makes a local commit on top of the original session base and opens a separate branch and worktree. The commit includes captured untracked files. Check for secrets before sharing.",
            )}
          </p>
          <p>
            {tr(
              "元の履歴は分岐操作の時点まで閲覧できます。選択版の記録後のやり取りも含みます。会話、承認、下書きは引き継ぎません。",
              "You can read the source history up to the fork, including activity after this snapshot. The new session starts with a fresh chat, no approvals and no drafts.",
            )}
          </p>
        </div>
      )}
    </>
  );
}
