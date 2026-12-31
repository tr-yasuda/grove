import { Document, Packer, Paragraph, Table } from "docx";
import { htmlToContent } from "docx/html";

export async function wordDocument(html: string) {
  const blocks = htmlToContent(html, {
    stylesheet: `.align-center { text-align: center; }
  .align-right { text-align: right; }
  .align-left { text-align: left; }
  pre, code { font-family: monospace; }`,
    onWarning() {
      throw Error("Word に変換できない内容があります。");
    },
  });
  // Word treats adjacent tables with the same style as one editable table.
  const children: (Paragraph | Table)[] = [];
  for (const block of blocks) {
    if (block instanceof Table && children.at(-1) instanceof Table)
      children.push(new Paragraph(""));
    children.push(block);
  }
  return Packer.toBlob(
    new Document({
      creator: "Grove",
      lastModifiedBy: "Grove",
      sections: [{ children }],
    }),
  );
}
