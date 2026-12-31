import { marked } from "marked";
import { expect, test } from "vitest";
import { markdownLinkTarget } from "../preview/markdownLinkTarget.ts";
import { markdownPathSuggestions } from "./markdownPathSuggestions.ts";

test("日本語と空白や記号を含むファイル名を補完し、プレビューで同じファイルを開ける", () => {
  const currentPath = "docs/index.md";
  const file = "docs/日本語 (初版)#%?&amp;.md";
  const suggestions = markdownPathSuggestions(currentPath, [file], "日本");

  expect(suggestions).toEqual([
    {
      label: "日本語 (初版)#%?&amp;.md",
      insertText: "日本語%20%28初版%29%23%25%3F%26amp%3B.md",
    },
  ]);
  const tokens = marked.lexer(`[案内](${suggestions[0].insertText})`);
  const destinations: string[] = [];
  marked.walkTokens(tokens, (token) => {
    if (token.type === "link") destinations.push(token.href);
  });
  expect(
    destinations.map((href) => markdownLinkTarget(currentPath, href)),
  ).toEqual([{ path: file }]);
});

test("親と現在のディレクトリを明示し、部分パスやファイル名でも絞り込める", () => {
  const currentPath = "docs/start/index.md";
  const files = [
    "docs/start/install.md",
    "docs/start/manual/quick-install.md",
    "docs/install.md",
    "README.md",
  ];

  expect(markdownPathSuggestions(currentPath, files, "./inst")).toEqual([
    { label: "./install.md", insertText: "./install.md" },
  ]);
  expect(markdownPathSuggestions(currentPath, files, "../inst")).toEqual([
    { label: "../install.md", insertText: "../install.md" },
  ]);
  expect(markdownPathSuggestions(currentPath, files, "../../RE")).toEqual([
    { label: "../../README.md", insertText: "../../README.md" },
  ]);
  expect(markdownPathSuggestions(currentPath, files, "manual/quick")).toEqual([
    { label: "manual/quick-install.md", insertText: "manual/quick-install.md" },
  ]);
  expect(
    markdownPathSuggestions(currentPath, files, "QUICK-installed"),
  ).toEqual([]);
  expect(markdownPathSuggestions(currentPath, files, "QUICK-inst")).toEqual([
    { label: "manual/quick-install.md", insertText: "manual/quick-install.md" },
  ]);
});

test("入力が空なら同じディレクトリのファイルを先に表示し、現在のファイルと重複は省く", () => {
  const currentPath = "docs/start/index.md";
  const files = [
    "README.md",
    "docs/start/manual/install.md",
    "docs/start/notes.md",
    "docs/start/index.md",
    "docs/start/guide.md",
    "docs/start/guide.md",
  ];

  expect(markdownPathSuggestions(currentPath, files, "")).toEqual([
    { label: "guide.md", insertText: "guide.md" },
    { label: "notes.md", insertText: "notes.md" },
    { label: "manual/install.md", insertText: "manual/install.md" },
    { label: "../../README.md", insertText: "../../README.md" },
  ]);
});

test("候補が多くても先頭60件までに抑え、さらに入力すれば残りからも選べる", () => {
  const files = Array.from(
    { length: 2000 },
    (_, index) => `docs/guide-${String(index).padStart(4, "0")}.md`,
  ).reverse();

  const suggestions = markdownPathSuggestions("docs/index.md", files, "");
  expect(suggestions).toHaveLength(60);
  expect(suggestions[0].label).toBe("guide-0000.md");
  expect(markdownPathSuggestions("docs/index.md", files, "guide-1999")).toEqual(
    [{ label: "guide-1999.md", insertText: "guide-1999.md" }],
  );
});

test("作業ツリーのファイルとして開けないパスは候補に出さない", () => {
  const currentPath = "docs/index.md";
  const files = [
    ".git/config",
    "docs/.GiT/HEAD",
    "docs/../outside.md",
    "docs/./alias.md",
    "docs//empty.md",
    "docs/folder/",
    "/absolute.md",
    "../outside.md",
    "docs/a\\b.md",
    "docs/a\nb.md",
    "docs/\uD800.md",
    "docs/.gitignore",
  ];

  expect(markdownPathSuggestions(currentPath, files, "")).toEqual([
    { label: ".gitignore", insertText: ".gitignore" },
  ]);
});

test("URL のスキームに見えるファイル名もプレビューで相対パスとして開ける", () => {
  const currentPath = "docs/index.md";
  const path = "docs/https:local.md";
  const [suggestion] = markdownPathSuggestions(currentPath, [path], "https");

  expect(suggestion).toEqual({
    label: "https:local.md",
    insertText: "./https%3Alocal.md",
  });
  expect(markdownLinkTarget(currentPath, suggestion.insertText)).toEqual({
    path,
  });
});

test("符号化済みのファイル名の途中でも、明示したディレクトリから補完する", () => {
  const currentPath = "docs/index.md";
  const files = ["docs/guide (new).md", "guide (new).md"];

  expect(markdownPathSuggestions(currentPath, files, "./")).toEqual([
    { label: "./guide (new).md", insertText: "./guide%20%28new%29.md" },
  ]);
  expect(markdownPathSuggestions(currentPath, files, "./guide%20%28n")).toEqual(
    [{ label: "./guide (new).md", insertText: "./guide%20%28new%29.md" }],
  );
  expect(markdownPathSuggestions(currentPath, files, "./../guide%20")).toEqual([
    { label: "./../guide (new).md", insertText: "./../guide%20%28new%29.md" },
  ]);
});

test("ファイル名に一致する候補を部分一致する近くのファイルより先に表示する", () => {
  const files = [
    ...Array.from({ length: 70 }, (_, index) => `docs/${index}-guide.md`),
    "docs/manual/guide.md",
  ];

  expect(
    markdownPathSuggestions("docs/index.md", files, "guide.md")[0],
  ).toEqual({
    label: "manual/guide.md",
    insertText: "manual/guide.md",
  });
});
test("明示した親ディレクトリの外で同じ接尾辞を持つファイルは候補にしない", () => {
  expect(
    markdownPathSuggestions(
      "docs/ja/index.md",
      ["intro.md", "docs/intro.md"],
      "../intro",
    ),
  ).toEqual([{ label: "../intro.md", insertText: "../intro.md" }]);
});
