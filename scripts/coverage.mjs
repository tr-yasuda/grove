import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const source = new URL("../docs/ultimate.json", import.meta.url);
const ids = JSON.parse(readFileSync(source, "utf8")).bundledPlugins;
const partial = {
	ByteCodeViewer: "JDK の javap による class 表示",
	Docker: "Docker build と Compose の限定コマンド",
	Git4Idea: "差分、履歴比較、worktree 作成とブランチ検索",
	HtmlTools: "単一ファイルの Monaco HTML 支援",
	JavaScript: "Monaco の JS・TS 言語サービス。プロジェクト索引なし",
	NodeJS: "package.json scripts の検出と実行",
	"com.intellij.css": "Monaco の CSS 支援",
	"com.intellij.database": "使い捨て SQLite。接続管理なし",
	"com.intellij.ja": "日本語 UI と Monaco 翻訳",
	"com.intellij.java": "JDK による構文診断。型検査なし",
	"com.intellij.modules.json": "JSON の診断と整形",
	"com.intellij.modules.pty4j": "node-pty による作業ツリー別端末",
	"com.intellij.platform.images": "ローカル画像の表示",
	"com.intellij.platform.vcs": "Git のみ",
	"com.intellij.problemsView": "開いているファイルの問題と位置への移動",
	"com.intellij.xml": "整形式チェック。スキーマ検証なし",
	"intellij.webp": "WebP 表示",
	"org.editorconfig.editorconfigjetbrains": "インデントの形式と幅",
	"org.intellij.plugins.markdown": "外部リソースを除くプレビュー",
	"org.jetbrains.idea.maven": "ルートのビルド・テスト実行",
	"org.jetbrains.plugins.gradle": "ルートのビルド・テスト実行",
	"org.jetbrains.plugins.less": "Monaco の Less 支援",
	"org.jetbrains.plugins.sass": "Monaco の SCSS 支援",
	"org.jetbrains.plugins.terminal": "xterm.js による入出力",
	"org.jetbrains.plugins.yaml": "構文診断",
	"org.toml.lang": "構文診断",
};
const next = new Set(
	"Coverage JUnit JavaScriptDebugger TestNG-J com.intellij.bookmarks com.intellij.lsp.ui com.intellij.platform.testRunner com.intellij.recentFiles com.intellij.structureView com.intellij.todo com.jetbrains.restClient intellij.javascript.eslint intellij.prettierJS org.jetbrains.kotlin org.jetbrains.plugins.github org.jetbrains.plugins.gitlab org.jetbrains.security.package-checker".split(
		" ",
	),
);
const host = new Set(
	"com.intellij com.intellij.idea.customization com.intellij.modules.jcef com.intellij.modules.jna com.intellij.modules.ultimate com.jetbrains.performancePlugin intellij.indexing.shared.core".split(
		" ",
	),
);
const mapped = [...Object.keys(partial), ...next, ...host];
assert.equal(new Set(mapped).size, mapped.length);
assert(mapped.every((i) => ids.includes(i)));
assert.equal(new Set(ids).size, 169);
const table = ids.map((id) => [
	id,
	partial[id]
		? "中核・部分対応"
		: next.has(id)
			? "中核・未実装"
			: host.has(id)
				? "現状不要"
				: "将来・未実装",
	partial[id] ??
		(host.has(id)
			? "IDEA のホスト・計測・索引基盤に依存"
			: next.has(id)
				? "実装・検査・レビューの往復に必要"
				: "言語環境、外部サービスや個別の開発手順に合わせて検討"),
]);
const output = [
	"# Ultimate 同梱 ID 別の対応計画",
	"",
	"対象と数え方は [配布物の確認記録](ultimate.md) を参照。Grove 単体での利用目的を分類した。機能の一部が対応する " +
		Object.keys(partial).length +
		" 件も、プラグイン互換性や同等性を示すものではない。同じ Grove の機能が複数行に対応する。未実装には汎用端末や色分けだけで可能な操作も含める。",
	"",
	"中核の次の順序は、テスト失敗行への移動、プロジェクト横断の定義と参照、GitHub・GitLab の差分と会話の照合。外部サービスとの連携では明示操作と認証の境界を保つ。現状不要の項目も目的に応じて Electron 向けの代替手段を見直す。",
	"",
	"| 同梱 ID | 優先度と状態 | 対応範囲・判断 |",
	"| --- | --- | --- |",
	...table.map((row) => "| " + row.join(" | ") + " |"),
	"",
].join("\n");
const dest = new URL("../docs/coverage.md", import.meta.url);
if (process.argv.includes("--check"))
	assert.equal(readFileSync(dest, "utf8"), output);
else writeFileSync(dest, output);
