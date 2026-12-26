#!/usr/bin/env bash
set -euo pipefail

test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
version=$(node -p 'require("./package.json").version')
case "$GITHUB_REF" in
refs/heads/main) tag=$(node scripts/release.ts plan) ;;
"refs/tags/v$version") tag="v$version" ;;
*)
  echo "配布対象外の参照です。" >&2
  exit 1
  ;;
esac

case "$tag" in
dev-*)
  version="$version-dev.g$GITHUB_SHA"
  options=(--prerelease --latest=false --title "Grove $version"
    --notes "開発版です。対象のコミットと導入手順は https://github.com/$GITHUB_REPOSITORY/tree/$GITHUB_SHA を参照してください。")
  ;;
*)
  options=(--draft --generate-notes)
  if test -f CHANGELOG.md; then
    awk '/^## / && ++count == 2 { exit } { print }' CHANGELOG.md >release/notes.md
    options+=(--notes-file release/notes.md)
  fi
  ;;
esac

archive="grove-$version-linux-x64.tar.gz"
(
  cd release/assets
  test -s "$archive"
  sha256sum "$archive" | cmp - SHA256SUMS
)

# GITHUB_TOKEN で追加したタグは別の push ワークフローを起動しない。
if git show-ref --verify --quiet "refs/tags/$tag"; then
  test "$(git rev-parse "refs/tags/$tag^{commit}")" = "$GITHUB_SHA"
else
  git push origin "$GITHUB_SHA:refs/tags/$tag"
fi

if existing=$(gh release view "$tag" --json assets,isDraft,isPrerelease); then
  jq -e --arg file "$archive" --arg tag "$tag" '
    ([.assets[].name] | contains([$file, "SHA256SUMS"])) and
    (if ($tag | startswith("dev-")) then .isPrerelease and (.isDraft | not) else (.isPrerelease | not) end)
  ' <<<"$existing" >/dev/null || {
    echo "既存の $tag の配布物または公開状態を確認してください。上書きしません。" >&2
    exit 1
  }
else
  gh release create "$tag" "release/assets/$archive" release/assets/SHA256SUMS \
    --verify-tag "${options[@]}"
fi

if [[ "$GITHUB_REF" == refs/heads/main ]]; then
  # 別の配布が先に完了した場合だけ、公開済みの版を巻き戻さずに追いつく。
  previous=$(git rev-parse --verify --quiet refs/remotes/origin/development || true)
  until git push origin "$GITHUB_SHA:refs/heads/development"; do
    git fetch --no-tags origin refs/heads/development
    current=$(git rev-parse FETCH_HEAD)
    if git merge-base --is-ancestor "$GITHUB_SHA" "$current"; then break; fi
    test "$previous" != "$current"
    git merge-base --is-ancestor "$current" "$GITHUB_SHA"
    if [ -n "$previous" ]; then git merge-base --is-ancestor "$previous" "$current"; fi
    previous=$current
  done
fi
