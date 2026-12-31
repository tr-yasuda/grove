import { marked } from "marked";
import { expect, test } from "vitest";
import { markdownLinkTarget } from "./markdownLinkTarget.ts";

test("Markdown のリンクを現在のファイルと同じディレクトリから解決する", () => {
  const tokens = marked.lexer("[案内](guide.md#intro)");
  const destinations: string[] = [];
  marked.walkTokens(tokens, (token) => {
    if (token.type === "link") destinations.push(token.href);
  });

  expect(
    destinations.map((href) => markdownLinkTarget("docs/index.md", href)),
  ).toEqual([{ path: "docs/guide.md", fragment: "intro" }]);
});

test.each([
  [
    "../共有/読み 方%23初版.md#%E5%B0%8E%E5%85%A5",
    {
      path: "docs/共有/読み 方#初版.md",
      fragment: "導入",
    },
  ],
  ["./index.md#導入", { path: "docs/start/index.md", fragment: "導入" }],
  ["../%2e%2e/README.md", { path: "README.md" }],
  ["a%2523b.md#%2523", { path: "docs/start/a%23b.md", fragment: "%23" }],
  [
    "a%3Fb.md#intro?note",
    { path: "docs/start/a?b.md", fragment: "intro?note" },
  ],
  ["notes%20and%20tips.md", { path: "docs/start/notes and tips.md" }],
  ["a&amp;b.md&#35;intro", { path: "docs/start/a&b.md", fragment: "intro" }],
  ["a%26amp%3Bb.md", { path: "docs/start/a&amp;b.md" }],
])(
  "パスとフラグメントを分け、相対リンク %s を一度復号する",
  (href, expected) => {
    expect(markdownLinkTarget("docs/start/index.md", href)).toEqual(expected);
  },
);

test.each(["", "#", "#intro", "guide%.md", "guide.md#%E3%81", "missing%FF.md"])(
  "ファイルパスがないか復号できない参照 %j を解決しない",
  (href) => {
    expect(markdownLinkTarget("docs/index.md", href)).toBeUndefined();
  },
);

test.each([
  "https://example.test/guide.md",
  "javascript:guide.md",
  "mailto:guide@example.test",
  "file:///guide.md",
  "https&colon;//example.test/guide.md",
  "%68ttps%3Aguide.md",
  " https://example.test/guide.md",
  "//example.test/guide.md",
  "/guide.md",
  "C:/guide.md",
  "C:%5Cguide.md",
  "\\server\\guide.md",
  "%2Fguide.md",
  "sub%2Fguide.md",
  "sub%5Cguide.md",
  "guide.md?mode=read",
  "guide.md&#63;mode=read",
  "../../guide.md",
  "%2e%2e/%2e%2e/guide.md",
  "../../docs/guide.md",
  "guide%00.md",
  "guide\t.md",
  "guide.md#head%0Aing",
  "guide.md#head%7Fing",
  "../.git/config",
  "../%2eGiT/config",
  "folder/",
  "folder//guide.md",
  "folder/.",
  "folder/..",
])("作業ツリー内の相対ファイルを指さない参照 %j を解決しない", (href) => {
  expect(markdownLinkTarget("docs/index.md", href)).toBeUndefined();
});

test("作業ツリー直下の文書から別のファイルを開き、空の見出しは省く", () => {
  expect(markdownLinkTarget("README.md", "./guide.md#")).toEqual({
    path: "guide.md",
  });
});
