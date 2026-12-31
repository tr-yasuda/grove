import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { XMLValidator } from "fast-xml-parser";
import { wordDocument } from "../ui/features/preview/wordDocument.ts";

it("Word 文書の見出し、チェックの状態とコードの空白をネイティブの要素に残す", async () => {
  const content =
    '<h1>出荷手順</h1><ul><li><input type="checkbox" disabled checked>確認済み</li><li><input type="checkbox" disabled>未対応</li></ul><pre><code>def check():\n    return 0</code></pre><ol start="5"><li>五番目</li></ol><p>&lt;script&gt;参考&lt;/script&gt;</p><table><tr><td>A</td></tr></table><table><tr><td>B</td></tr></table>';
  const blob = await wordDocument(content);
  expect(blob.type).toBe(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  const dir = await mkdtemp(join(tmpdir(), "grove-word-"));
  try {
    const file = join(dir, "確認用.docx");
    await writeFile(file, new Uint8Array(await blob.arrayBuffer()));
    const read = (part: string) =>
      execFileSync("unzip", ["-p", file, part], { encoding: "utf8" });
    const xml = read("word/document.xml");
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml.split("</w:tbl>").at(1)?.split("<w:tbl>")[0]).toMatch(
      /^<w:p[ />]/,
    );
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain("出荷手順");
    expect(xml).toContain('w14:checked w14:val="1"');
    expect(xml).toContain('w14:checked w14:val="0"');
    expect(xml).toContain("    return 0");
    expect(xml).toContain("&lt;script&gt;参考&lt;/script&gt;");
    expect(read("word/numbering.xml")).toMatch(
      /<w:start(?:Override)? w:val="5"/,
    );
    expect(read("word/_rels/document.xml.rels")).not.toContain(
      'TargetMode="External"',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("変換器が本文の一部を省略するときは不完全なファイルを返さない", async () => {
  await expect(wordDocument("<p>保存対象</p><video></video>")).rejects.toThrow(
    "Word に変換できない内容があります。",
  );
});
