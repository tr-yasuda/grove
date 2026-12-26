import { tr } from "../../shared/ja.ts";

export function GitHubQueryStatus({
  pending,
  error,
}: {
  pending: boolean;
  error?: string;
}) {
  return (
    <>
      {pending && (
        <output className="text-grove-dim">
          {tr("読み込み中…", "Loading…")}
        </output>
      )}
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap break-words text-red-300"
        >
          {error}
        </p>
      )}
    </>
  );
}

export function GitHubPartial() {
  return (
    <output className="text-amber-200">
      {tr(
        "取得できた範囲を表示しています。",
        "Showing the data that could be retrieved.",
      )}
    </output>
  );
}

export function focusGitHubHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}
