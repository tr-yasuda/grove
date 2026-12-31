import { expect, it } from "vitest";
import {
  contentsPlan,
  contentsEdit,
  preservesHeadings,
} from "./markdownContents.ts";

it("選んだ空行に目次を置き、階層と装飾文字の表示を保つ", () => {
  const text = "# 案内\r\n\r\n## 使い方\r\n#### 保存 [A]\r\n";
  const plan = contentsPlan(text, 2);
  const edit = contentsEdit(plan, new Set());
  expect(edit.text).toBe(
    "# 案内\r\n\r\n<!-- TOC -->\r\n\r\n- [案内](#案内)\r\n  - [使い方](#使い方)\r\n    - [保存 \\[A\\]](#保存-a)\r\n\r\n<!-- TOC -->\r\n\r\n## 使い方\r\n#### 保存 [A]\r\n",
  );
  expect(contentsEdit(contentsPlan(edit.text, 1), new Set()).text).toBe(
    edit.text,
  );
});

it("同名見出しを除外・復帰しても参照先が別の見出しへ移らない", () => {
  const text = "# Top\n\n## 同じ\n\n## 同じ\n";
  const omitted = contentsEdit(contentsPlan(text, 2), new Set([3]));
  expect(omitted.text).toContain("  - [同じ](#同じ-1)");
  expect(omitted.text).not.toContain("[同じ](#同じ)");
  expect(omitted.text).toContain("<!-- omit from toc -->\n## 同じ");
  const restored = contentsEdit(contentsPlan(omitted.text, 1), new Set());
  expect(restored.text).toBe(
    contentsEdit(contentsPlan(text, 2), new Set()).text,
  );
});

it.each([
  "<!-- TOC -->",
  "<!-- TOC -->\n本文\n<!-- TOC -->",
  "<!-- TOC -->\n- [guide](other.md)\n<!-- TOC -->",
  "<!-- TOC -->\n<!-- TOC -->\n<!-- TOC -->",
])("更新範囲を確定できない目次は書き換えない (%s)", (block) => {
  expect(() => contentsPlan(block + "\n\n# 見出し", 1)).toThrow("markers");
});

it("コードブロックの例の目次は元のまま残し、内部への挿入を拒否する", () => {
  const text = "# Top\n\n```md\n<!-- TOC -->\n```\n";
  expect(() => contentsPlan(text, 4)).toThrow("position");
  expect(contentsEdit(contentsPlan(text, 2), new Set()).text).toContain(
    "```md\n<!-- TOC -->\n```",
  );
});

it("反映後の見出しの深さ・名前・除外状態・目次の崩れを検出する", () => {
  const plan = contentsPlan("# Original\n\n## Body", 1);
  const edit = contentsEdit(plan, new Set([3]));
  expect(preservesHeadings(plan, edit.text, new Set([3]))).toBe(true);
  for (const broken of [
    edit.text.replace("## Body", "# Body"),
    edit.text.replace("## Body", "## Body!"),
    edit.text.replace("<!-- omit from toc -->", ""),
    edit.text.replace("<!-- TOC -->", ""),
  ]) {
    expect(preservesHeadings(plan, broken, new Set([3]))).toBe(false);
  }
});
it("記号だけの見出しが複数あっても実在するリンク先の名前を奪わない", () => {
  const plan = contentsPlan("# !!!\n# ???\n# -1\n# Setup", 1);
  expect(contentsEdit(plan, new Set()).block).toBe(
    "<!-- TOC -->\n\n- [-1](#-1)\n- [Setup](#setup)\n\n<!-- TOC -->",
  );
});
it("正しい目次の後ろに余分なマーカーがある場合も範囲を決めつけない", () => {
  expect(() =>
    contentsPlan(
      "<!-- TOC -->\n- [A](#a)\n<!-- TOC -->\n\n# A\n\n<!-- TOC -->",
      1,
    ),
  ).toThrow("markers");
});
it("目次より前にある見出しを除外しても、目次と前後の本文を重複させない", () => {
  const plan = contentsPlan("# Guide\n\n## First\n## Second\n\n最後", 5);
  const edit = contentsEdit(plan, new Set([1]));
  expect(edit.text).toBe(
    "<!-- omit from toc -->\n# Guide\n\n## First\n## Second\n\n<!-- TOC -->\n\n- [First](#first)\n- [Second](#second)\n\n<!-- TOC -->\n\n最後",
  );
});

it("除外コメントが連続していても見出しを復帰できる", () => {
  const plan = contentsPlan(
    "# Top\n<!-- omit from toc -->\n<!-- omit from toc -->\n## Part\n",
    1,
  );
  const edit = contentsEdit(plan, new Set());
  expect(edit.text).not.toContain("omit from toc");
  expect(preservesHeadings(plan, edit.text, new Set())).toBe(true);
});

it("2つのマーカー間が空なら見出しから目次を補う", () => {
  const plan = contentsPlan("<!-- TOC -->\n\n<!-- TOC -->\n\n# 日", 1);
  expect(contentsEdit(plan, new Set()).text).toBe(
    "<!-- TOC -->\n\n- [日](#日)\n\n<!-- TOC -->\n\n# 日",
  );
});
it("先頭のメタデータ内に目次を入れず、本文の見出しだけを選択可能にする", () => {
  const text = "---\ntitle: Guide\n# memo\n---\n\n# Article";
  expect(() => contentsPlan(text, 1)).toThrow("position");
  const plan = contentsPlan(text, 5);
  expect(plan.headings.map((h) => h.label)).toEqual(["Article"]);
  expect(
    contentsEdit(plan, new Set()).text.startsWith(
      "---\ntitle: Guide\n# memo\n---\n",
    ),
  ).toBe(true);
});
