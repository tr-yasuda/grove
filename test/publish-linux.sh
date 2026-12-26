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
previous="dev-$(git rev-parse HEAD)"
git tag "$previous"
git commit -q --allow-empty -m "未公開の変更"
git tag "dev-$(git rev-parse HEAD)"
git commit -q --allow-empty -m 'fix: 起動を直す'
git push -q origin main --tags
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_REF=refs/heads/main GITHUB_SHA GITHUB_REPOSITORY=test/grove
export PREVIOUS_DEV="$previous"
export PATH="$root:$PATH"
cat >"$root/gh" <<'END'
#!/bin/sh
set -eu
if [ "$1" = api ]; then echo "$PREVIOUS_DEV"; echo v0.1.0; exit 0; fi
case "$2" in
view) test -f "$3.state" && cat "$3.state";;
create)
 echo "$*" >> published
 test ! -f "$3.state"
 case "$3" in dev-*) prerelease=true;; *) prerelease=false;; esac
 echo '{"assets":[{"name":"SHA256SUMS"},{"name":"'"${4##*/}"'"}],"isDraft":false,"isPrerelease":'"$prerelease"'}' > "$3.state"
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
grep -q -- "--generate-notes" published
grep -q -- "--notes-start-tag $previous" published
grep -q -- "--latest=false" published
git fetch -q origin --tags
test "$(git rev-parse "dev-$GITHUB_SHA")" = "$GITHUB_SHA"
test "$(git rev-parse origin/development)" = "$GITHUB_SHA"
echo "PASS 開発版の再実行はタグと配布物を重複作成しない"
next=$(git commit-tree "HEAD^{tree}" -p HEAD -m '次の開発版')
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
git tag v0.1.1
git commit -q --allow-empty -m 'fix: 配布待ちの変更'
echo '{"type":"module","version":"0.1.2"}' >package.json
printf '## v0.1.2\n\n- 起動を直す\n' >CHANGELOG.md
git add CHANGELOG.md package.json
git commit -qm 'chore: 版を更新する'
git push -q origin main
GITHUB_SHA=$(git rev-parse HEAD)
stage 0.1.2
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
test "$(wc -l <published)" = 1
git fetch -q origin --tags
test "$(git rev-parse v0.1.2)" = "$GITHUB_SHA"
echo "PASS 安定版のタグを作成し、確認前に Release を作らない"
GITHUB_REF=refs/tags/v0.1.2
export GITHUB_EVENT_NAME=workflow_dispatch
export VERIFIED_SHA256=invalid
if bash "$base/scripts/publish-linux.sh"; then exit 1; fi
test "$(wc -l <published)" = 1
VERIFIED_SHA256=$(cut -d' ' -f1 release/assets/SHA256SUMS)
bash "$base/scripts/publish-linux.sh"
bash "$base/scripts/publish-linux.sh"
test "$(wc -l <published)" = 2
grep 'create v0.1.2 ' published | grep -q -- '--latest --generate-notes'
grep 'create v0.1.2 ' published | grep -q -- '--notes-start-tag v0.1.0'
grep 'create v0.1.2 ' published | grep -q -- '--notes-file release/notes.md'
if grep -q -- '--draft' published; then exit 1; fi
grep -q '起動を直す' release/notes.md
echo "PASS 確認した安定版だけに前の安定版からの変更と注意事項を付ける"
echo '{"assets":[{"name":"SHA256SUMS"},{"name":"grove-0.1.2-linux-x64.tar.gz"}],"isDraft":true,"isPrerelease":false}' >v0.1.2.state
if bash "$base/scripts/publish-linux.sh"; then exit 1; fi
echo "PASS 添付後に停止した下書きを公開済みと扱わない"
git commit -q --allow-empty -m 'fix: 後続の修正'
GITHUB_SHA=$(git rev-parse HEAD)
GITHUB_REF=refs/tags/v0.1.2
if bash "$base/scripts/publish-linux.sh"; then exit 1; fi
test "$(wc -l <published)" = 2
echo "PASS 別のコミットのタグを再利用しない"
