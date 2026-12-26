#!/usr/bin/env bash
set -euo pipefail
base=$PWD
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cd "$root"
git init -q --bare --object-format=sha256 remote
git init -q -b main --object-format=sha256 app
cd app
git remote add origin "$root/remote"
git config tag.gpgSign false
git config commit.gpgsign false
git config user.name Test
git config user.email test@example.org
mkdir -p scripts release/assets
cp "$base"/scripts/release.ts scripts/
echo '{"type":"module","version":"0.1.0"}' >package.json
git add .
git commit -qm base
git tag v0.1.0
git commit -q --allow-empty -m 'fix: 起動を直す'
git push -q origin main --tags
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_REF=refs/heads/main GITHUB_SHA GITHUB_REPOSITORY=test/grove
export PATH="$root:$PATH"
cat >"$root/gh" <<'END'
#!/bin/sh
set -eu
case "$2" in
view) test -f "$3.state" && cat "$3.state";;
create)
 echo "$*" >> published
 test ! -f "$3.state"
 echo '{"assets":[{"name":"SHA256SUMS"},{"name":"'"${4##*/}"'"}],"isDraft":false,"isPrerelease":true}' > "$3.state"
 ;;
*) exit 1;;
esac
END
chmod +x "$root/gh"
stage() {
  echo test >"release/assets/grove-$1-linux-x64.tar.gz"
  (
    cd release/assets
    sha256sum "grove-$1-linux-x64.tar.gz" >SHA256SUMS
  )
}
node scripts/release.ts stamp
stage "$(node -p 'require("./package.json").version')"
git restore package.json
bash "$base/scripts/publish-linux.sh"
bash "$base/scripts/publish-linux.sh"
test "$(wc -l <published)" = 1
grep -q -- '--prerelease' published
git fetch -q origin --tags
test "$(git rev-parse "dev-$GITHUB_SHA")" = "$GITHUB_SHA"
test "$(git rev-parse origin/development)" = "$GITHUB_SHA"
echo "PASS 開発版の再実行はタグと配布物を重複作成しない"
next=$(git commit-tree HEAD^{tree} -p HEAD -m '次の開発版')
git push -q "$root/remote" "$next:refs/heads/development"
git update-ref refs/remotes/origin/development HEAD^
bash "$base/scripts/publish-linux.sh"
test "$(git --git-dir="$root/remote" rev-parse development)" = "$next"
echo "PASS 遅れて終了した配布ジョブは公開済みの新しい版を維持する"
echo '{"assets":[],"isDraft":true}' >"dev-$GITHUB_SHA.state"
if bash "$base/scripts/publish-linux.sh" 2>/dev/null; then exit 1; fi
test "$(wc -l <published)" = 1
echo "PASS 不完全な下書きを上書きしない"
git merge -q --ff-only "$next"
git commit -q --allow-empty -m 'fix: 配布待ちの変更'
echo '{"type":"module","version":"0.1.1"}' >package.json
printf '## v0.1.1\n\n- 起動を直す\n' >CHANGELOG.md
git add CHANGELOG.md package.json
git commit -qm 'chore: 版を更新する'
git push -q origin main
GITHUB_SHA=$(git rev-parse HEAD)
stage 0.1.1
cat >.git/hooks/pre-push <<'END'
#!/bin/sh
while read -r localRef localOid remoteRef remoteOid; do
  if [ "$remoteRef" = refs/heads/development ]; then
    parent=$(git rev-parse HEAD^)
    if [ "$remoteOid" != "$parent" ]; then
      git --git-dir="$2" update-ref "$remoteRef" "$parent" "$remoteOid" || exit 1
    fi
  fi
done
END
chmod +x .git/hooks/pre-push
bash "$base/scripts/publish-linux.sh"
test "$(git --git-dir="$root/remote" rev-parse development)" = "$GITHUB_SHA"
echo "PASS 配布中に先行ジョブが親コミットまで更新しても対象版まで進む"
grep -q -- '--draft' published
git fetch -q origin --tags
test "$(git rev-parse v0.1.1)" = "$GITHUB_SHA"
echo "PASS 版を更新したコミットにタグを付けて安定版の下書きを作る"
git commit -q --allow-empty -m 'fix: 後続の修正'
GITHUB_SHA=$(git rev-parse HEAD)
GITHUB_REF=refs/tags/v0.1.1
if bash "$base/scripts/publish-linux.sh"; then exit 1; fi
test "$(wc -l <published)" = 2
echo "PASS 別のコミットのタグを再利用しない"
