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

if [[ "$tag" == dev-* ]]; then version="$version-dev.g$GITHUB_SHA"; fi
archive="grove-$version-linux-x64.tar.gz"
(
  cd release/assets
  test -s "$archive"
  sha256sum "$archive" | cmp - SHA256SUMS
)

releasePR=""
if [[ "$tag" != dev-* ]]; then
  releasePR=$(gh api "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/pulls" |
    jq -ce --arg sha "$GITHUB_SHA" --arg repo "$GITHUB_REPOSITORY" '
      map(select(.merge_commit_sha == $sha and .merged_at != null and
        .base.ref == "main" and .head.repo.full_name == $repo and
        .user.login == "github-actions[bot]" and
        .head.ref == "release-please--branches--main--components--grove-ade"))
      | if length == 1 then .[0] else error("版更新 PR を特定できません。") end')
fi

# GITHUB_TOKEN で追加したタグは別の push ワークフローを起動しない。
if git show-ref --verify --quiet "refs/tags/$tag"; then
  test "$(git rev-parse "refs/tags/$tag^{commit}")" = "$GITHUB_SHA"
else
  git tag "$tag" "$GITHUB_SHA"
  git push origin "refs/tags/$tag"
fi

if existing=$(gh release view "$tag" --json assets,isDraft,isPrerelease); then
  jq -e --arg file "$archive" --arg tag "$tag" '
    ([.assets[].name] | contains([$file, "SHA256SUMS"])) and
    (.isDraft == false) and (.isPrerelease == ($tag | startswith("dev-")))
  ' <<<"$existing" >/dev/null || {
    echo "既存の $tag の配布物または公開状態を確認してください。上書きしません。" >&2
    exit 1
  }
else
  gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
    --jq '.[] | select(.draft | not) | .tag_name' >release/published-tags
  firstPublishedTag() {
    awk '
      FILENAME != "-" { published[$1] = 1; next }
      !found && $1 in published { print; found = 1 }
    ' release/published-tags -
  }
  if [[ "$tag" == dev-* ]]; then
    # 並行ジョブの公開順は main の履歴順と一致しない。
    previousTag=$(git log --first-parent --format=dev-%H HEAD^ | firstPublishedTag)
    options=(--generate-notes --prerelease --latest=false --title "Grove $version"
      --notes "開発版です。対象のコミットと導入手順は https://github.com/$GITHUB_REPOSITORY/tree/$GITHUB_SHA を参照してください。")
  else
    stableTags=$(git tag --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$')
    if [[ "$(head -n1 <<<"$stableTags")" != "$tag" ]]; then
      echo "新しい版のタグがあるため Latest を変更しません。" >&2
      exit 1
    fi
    previousTag=$(tail -n +2 <<<"$stableTags" | firstPublishedTag)
    # 初回の v0.1.0 は main から分岐しているため、祖先のタグだけでは比較元を選べない。
    if [[ -z "$previousTag" && "$stableTags" != "$tag" ]]; then
      previousTag=$(tail -n1 <<<"$stableTags")
    fi
    options=(--latest --generate-notes)
    awk '/^## / { if (started) exit; started = 1; next }
         /^<!-- Release notes generated/ { exit }
         started { print }' CHANGELOG.md >release/notes.md
    if grep -q '[^[:space:]]' release/notes.md; then options+=(--notes-file release/notes.md); fi
  fi
  if [[ -n "$previousTag" ]]; then options+=(--notes-start-tag "$previousTag"); fi
  gh release create "$tag" "release/assets/$archive" release/assets/SHA256SUMS \
    --verify-tag "${options[@]}"
fi

# マージ済み PR に pending が残ると release-please は次の PR を作成しない。
if [[ -n "$releasePR" ]] && jq -e 'any(.labels[]; .name == "autorelease: pending")' <<<"$releasePR" >/dev/null; then
  gh pr edit "$(jq -r .number <<<"$releasePR")" --remove-label 'autorelease: pending'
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
