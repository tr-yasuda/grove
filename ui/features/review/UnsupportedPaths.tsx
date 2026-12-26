import { tr } from "../../shared/ja.ts";

export function UnsupportedPaths({
  paths,
  review,
}: {
  paths?: string[];
  review?: boolean;
}) {
  if (!paths?.length) return null;
  return (
    <div className="max-h-32 overflow-auto px-2 py-1 text-xs text-amber-300 wrap-anywhere">
      <p>
        {review
          ? tr(
              "UTF-8 で読めないパスを含むため、レビュー完了を記録できません。",
              "Can't save a review point because some paths aren't valid UTF-8.",
            )
          : tr(
              "UTF-8 で読めないパスは操作できません。",
              "Paths that aren't valid UTF-8 are unavailable.",
            )}
      </p>
      {paths.map((path, index) => (
        <code className="block whitespace-pre-wrap" key={index}>
          {path}
        </code>
      ))}
    </div>
  );
}
