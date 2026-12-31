// @vitest-environment jsdom
import DOMPurify from "dompurify";
import { Renderer } from "marked";
import { expect, test } from "vitest";
import { markdownImageSlots } from "./markdownImageSlots.ts";
import { renderMarkdownBlocks } from "./markdownRenderedBlocks.ts";

function preview(markdown: string) {
  const renderer = new Renderer();
  const marker = crypto.randomUUID();
  const images = markdownImageSlots("docs/guide.md", marker, renderer);
  const { html } = renderMarkdownBlocks(markdown, renderer, marker);
  const content = document.createElement("div");
  content.replaceChildren(
    DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["img"],
      FORBID_ATTR: ["href", "src"],
    }) ?? "",
  );
  return { content, slots: images.collect(content) };
}

test("Markdown の相対画像から作業ツリー内のパスと説明を取得する", () => {
  const { content, slots } = preview(
    '前 ![**構成** &amp; 例](../assets/図%20%23%28検証%29.PNG "補足 &amp; 詳細") 後',
  );

  expect(slots).toHaveLength(1);
  expect(slots[0]).toEqual({
    placeholder: expect.any(HTMLElement),
    path: "assets/図 #(検証).PNG",
    alt: "構成 & 例",
    title: "補足 & 詳細",
  });
  expect(content.contains(slots[0].placeholder)).toBe(true);
});

test("HTML の画像と偽の表示位置、コード、非表示の画像には操作を出さない", () => {
  const { content, slots } = preview(
    [
      '<img src="image.png" alt="HTML"><span data-markdown-image="other-0">偽</span>',
      "",
      "`![インラインコード](inline.png)`",
      "",
      "```md",
      "![コードフェンス](fence.png)",
      "```",
      "",
      "<span hidden>![非表示](hidden.png)</span>",
      "",
      "<span inert>![操作対象外](inert.png)</span>",
      "",
      "![表示](image.png)",
    ].join("\n"),
  );

  expect(slots.map(({ path }) => path)).toEqual(["docs/image.png"]);
  expect(content.querySelector("img, [data-markdown-image]")).toBeNull();
});

test.each([
  "https://example.invalid/image.png",
  "//example.invalid/image.png",
  "/image.png",
  "../../image.png",
  "../.git/image.png",
  "../assets/image.svg",
  "../assets/image.png?",
  "../assets/image.png#",
  "../assets/image.png&#35;part",
  "../assets/image.png?query",
  "../assets/image.png#part",
])("対応しない参照 %s の代替テキストをリンク名に追加しない", (href) => {
  const { content, slots } = preview(`[![画像](${href})](guide.md)`);

  expect(slots).toEqual([]);
  expect(content.querySelector("a")?.textContent).toBe("");
});

test("リンク内の画像の代替テキストをリンク名に残し、画像操作をリンクの外へ元の順番で出す", () => {
  const { content, slots } = preview(
    "[![&lt;印&gt;](first.png)![②](second.png)](guide.md) [![](third.png)](other.md)",
  );
  const [named, unnamed] = content.querySelectorAll("a");

  expect(named.textContent).toBe("<印>②");
  expect(unnamed.textContent).toBe("");
  expect(slots.map(({ alt }) => alt)).toEqual(["<印>", "②", ""]);
  expect(named.nextSibling).toBe(slots[0].placeholder);
  expect(named.nextSibling?.nextSibling).toBe(slots[1].placeholder);
  expect(unnamed.nextSibling).toBe(slots[2].placeholder);
});
test("代替テキストの HTML を表示用の要素として扱わない", () => {
  const { slots } = preview("![<b>構成</b> \\*図\\*](image.jpg)");
  expect(slots[0].alt).toBe("構成 *図*");
});
