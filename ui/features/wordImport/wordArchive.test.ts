import { Buffer } from "node:buffer";
import JSZip from "jszip";
import mammoth from "mammoth";
import { expect, it } from "vitest";
import { wordArchive } from "./wordArchive.ts";

const CONTENT_TYPES = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const ROOT_RELATIONSHIPS = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function documentArchive(
  body = "<w:p><w:r><w:t>確認する本文</w:t></w:r></w:p>",
) {
  return new JSZip()
    .file("[Content_Types].xml", CONTENT_TYPES)
    .file("_rels/.rels", ROOT_RELATIONSHIPS)
    .file(
      "word/document.xml",
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    );
}

it("Word の本文を変換できる ZIP を生成する", async () => {
  const input = await documentArchive().generateAsync({ type: "arraybuffer" });
  const normalized = await wordArchive(input);
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(normalized),
  });
  expect(normalized).not.toBe(input);
  expect(result.value.trim()).toBe("確認する本文");
});

it("8 MiB を超える入力を容量超過として返す", async () => {
  const input = new ArrayBuffer(8 * 1024 * 1024 + 1);
  await expect(wordArchive(input)).rejects.toThrow(RangeError);
});

it("ZIP に含まれる画像もファイル数の上限に数える", async () => {
  const source = documentArchive();
  for (let index = 0; index < 256; index++) {
    source.file(`word/media/image${index}.png`, new Uint8Array());
  }
  const input = await source.generateAsync({ type: "arraybuffer" });
  await expect(wordArchive(input)).rejects.toThrow(RangeError);
});

it("圧縮時に小さくても本文 XML の展開バイト数が上限を超えたら止める", async () => {
  const body = `<w:p><w:r><w:t>${"文".repeat(3 * 1024 * 1024)}</w:t></w:r></w:p>`;
  const input = await documentArchive(body).generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
  });
  expect(input.byteLength).toBeLessThan(64 * 1024);
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toThrow(RangeError);
});

it("画像と埋め込みマクロのファイルを除き、画像の代替テキストは変換できる", async () => {
  const source = documentArchive(`<w:p><w:r><w:drawing>
    <wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <wp:docPr id="1" name="図" descr="集計の図"/>
      <a:graphic><a:graphicData><pic:pic><pic:blipFill>
        <a:blip r:embed="rId2"/>
      </pic:blipFill></pic:pic></a:graphicData></a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>`);
  source.file(
    "word/_rels/document.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/>
    </Relationships>`,
  );
  source.file("word/media/image.png", new Uint8Array([137, 80, 78, 71]));
  source.file("word/vbaProject.bin", new Uint8Array([1, 2, 3]));
  const input = await source.generateAsync({ type: "arraybuffer" });
  const normalized = await wordArchive(input);
  const archive = await JSZip.loadAsync(normalized);
  expect(archive.file("word/media/image.png")).toBeNull();
  expect(archive.file("word/vbaProject.bin")).toBeNull();
  const result = await mammoth.convertToHtml(
    { buffer: Buffer.from(normalized) },
    {
      externalFileAccess: false,
      convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
    },
  );
  expect(result.value).toContain('alt="集計の図"');
});

it.each([
  ["深さ", "<w:sdt>".repeat(65) + "</w:sdt>".repeat(65)],
  ["要素数", "<w:p/>".repeat(100_001)],
])("本文 XML の%sの上限を超えたら止める", async (_limit, body) => {
  const input = await documentArchive(body).generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
  });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toThrow(RangeError);
});

it("整形式でない本文を文書の内容を含まないエラーで拒否する", async () => {
  const input = await documentArchive(
    "<w:p>テスト専用データ</w:r>",
  ).generateAsync({
    type: "arraybuffer",
  });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it("文書型宣言がある XML を処理しない", async () => {
  const source = documentArchive();
  source.file("word/settings.xml", "<!DOCTYPE settings><settings/>");
  const input = await source.generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it.each([
  {
    format: "Transitional",
    mainNamespace:
      "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    relationshipNamespace:
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  },
  {
    format: "Strict",
    mainNamespace: "http://purl.oclc.org/ooxml/wordprocessingml/main",
    relationshipNamespace:
      "http://purl.oclc.org/ooxml/officeDocument/relationships",
  },
])(
  "$format の本文が標準とは異なる名前の部品にあっても読み込む",
  async ({ mainNamespace, relationshipNamespace }) => {
    const source = documentArchive();
    const mainPart = source.file("word/document.xml");
    if (!mainPart) throw new Error();
    const mainXml = await mainPart.async("string");
    source.file(
      "word/main.part",
      mainXml.replace(
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        mainNamespace,
      ),
    );
    source.remove("word/document.xml");
    source.file(
      "[Content_Types].xml",
      CONTENT_TYPES.replace("document.xml", "main.part"),
    );
    source.file(
      "_rels/.rels",
      ROOT_RELATIONSHIPS.replace("document.xml", "main.part").replace(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        relationshipNamespace,
      ),
    );
    const input = await source.generateAsync({ type: "arraybuffer" });
    const normalized = await wordArchive(input);
    const result = await mammoth.extractRawText({
      buffer: Buffer.from(normalized),
    });
    expect(result.value.trim()).toBe("確認する本文");
  },
);

it("本文の部品を宣言していない ZIP を Word 文書として扱わない", async () => {
  const source = documentArchive().remove("_rels/.rels");
  const input = await source.generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it.each(["LE", "BE"])(
  "UTF-16%s で保存された Word 本文を UTF-8 に変換する",
  async (order) => {
    const source = documentArchive();
    const part = source.file("word/document.xml");
    if (!part) throw new Error();
    const xml = await part.async("string");
    const data = Buffer.from(
      `\uFEFF<?xml version="1.0" encoding="UTF-16"?>${xml}`,
      "utf16le",
    );
    source.file("word/document.xml", order === "BE" ? data.swap16() : data);
    const input = await source.generateAsync({ type: "arraybuffer" });
    const normalized = await wordArchive(input);
    const result = await mammoth.extractRawText({
      buffer: Buffer.from(normalized),
    });
    expect(result.value.trim()).toBe("確認する本文");
  },
);

it("ZIP コメントのあるストリーミング ZIP から本文を読める", async () => {
  const input = await documentArchive().generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
    comment: "保存時のコメント",
    streamFiles: true,
  });
  const normalized = await wordArchive(input);
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(normalized),
  });
  expect(result.value.trim()).toBe("確認する本文");
});

it("ZIP64 の終端レコードを使う小さな Word 文書を読み込む", async () => {
  const source = documentArchive();
  const zip = await source.generateAsync({ type: "nodebuffer" });
  const end = zip.subarray(-22);

  // PKWARE APPNOTE 4.3.14–4.3.16。
  const zip64 = Buffer.alloc(76);
  zip64.writeUInt32LE(0x06064b50, 0);
  zip64.writeBigUInt64LE(44n, 4);
  zip64.writeUInt16LE(45, 12);
  zip64.writeUInt16LE(45, 14);
  zip64.writeBigUInt64LE(BigInt(end.readUInt16LE(8)), 24);
  zip64.writeBigUInt64LE(BigInt(end.readUInt16LE(10)), 32);
  zip64.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  zip64.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
  zip64.writeUInt32LE(0x07064b50, 56);
  zip64.writeBigUInt64LE(BigInt(zip.byteLength - end.length), 64);
  zip64.writeUInt32LE(1, 72);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);

  const input = Uint8Array.from(
    Buffer.concat([zip.subarray(0, -22), zip64, end]),
  ).buffer;
  const normalized = await wordArchive(input);
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(normalized),
  });
  expect(result.value.trim()).toBe("確認する本文");
});

it("保存が途中で終わった ZIP を拒否する", async () => {
  const input = await documentArchive().generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input.slice(0, -1));
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it("空のファイルを拒否する", async () => {
  await expect(wordArchive(new ArrayBuffer(0))).rejects.toMatchObject({
    name: "Error",
    message: "",
  });
});

it("同じ名前を大文字小文字だけ変えて付けた部品がある文書を拒否する", async () => {
  const source = documentArchive().file("word/DOCUMENT.xml", "<w:document/>");
  const input = await source.generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it.each([
  {
    name: "別の名前空間にある部品の種類の宣言",
    path: "[Content_Types].xml",
    contents: CONTENT_TYPES.replace(
      "http://schemas.openxmlformats.org/package/2006/content-types",
      "urn:test",
    ),
  },
  {
    name: "別の名前空間にあるパッケージの関連付け",
    path: "_rels/.rels",
    contents: ROOT_RELATIONSHIPS.replace(
      "http://schemas.openxmlformats.org/package/2006/relationships",
      "urn:test",
    ),
  },
  {
    name: "マクロ有効文書の種類",
    path: "[Content_Types].xml",
    contents: CONTENT_TYPES.replace(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
      "application/vnd.ms-word.document.macroEnabled.main+xml",
    ),
  },
  {
    name: "同じ部品を指す重複した種類",
    path: "[Content_Types].xml",
    contents: CONTENT_TYPES.replace(
      "</Types>",
      '<Override PartName="/word/DOCUMENT.xml" ContentType="application/xml"/></Types>',
    ),
  },
  {
    name: "同じ拡張子を指す重複した種類",
    path: "[Content_Types].xml",
    contents: CONTENT_TYPES.replace(
      "</Types>",
      '<Default Extension="XML" ContentType="application/xml"/></Types>',
    ),
  },
  {
    name: "種類が欠けた部品の宣言",
    path: "[Content_Types].xml",
    contents: CONTENT_TYPES.replace('ContentType="application/xml"', ""),
  },
  {
    name: "別の名前空間にある本文",
    path: "word/document.xml",
    contents: '<w:document xmlns:w="urn:test"><w:body/></w:document>',
  },
  {
    name: "本文のない文書",
    path: "word/document.xml",
    contents:
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
  },
  {
    name: "外部のファイルを指す本文参照",
    path: "_rels/.rels",
    contents: ROOT_RELATIONSHIPS.replace(
      'Target="word/document.xml"',
      'TargetMode="External" Target="https://example.test/document.xml"',
    ),
  },
  {
    name: "ZIP 内にない XML への本文参照",
    path: "_rels/.rels",
    contents: ROOT_RELATIONSHIPS.replace(
      'Target="word/document.xml"',
      'Target="word/missing.xml"',
    ),
  },
])("$name を含む ZIP は文書として扱わない", async ({ path, contents }) => {
  const input = await documentArchive()
    .file(path, contents)
    .generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it("XML のコメントと引用符の中にある記号はタグと区別する", async () => {
  const source = documentArchive(`<!-- <!DOCTYPE unused> --><w:p>
    <w:r><w:t data-test="/>">本文</w:t></w:r>
  </w:p>`);
  const input = await source.generateAsync({ type: "arraybuffer" });
  const normalized = await wordArchive(input);
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(normalized),
  });
  expect(result.value.trim()).toBe("本文");
});

it("ファイルのローカルヘッダーが壊れた ZIP を拒否する", async () => {
  const input = await documentArchive().generateAsync({ type: "arraybuffer" });
  new DataView(input).setUint32(0, 0, true);
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it("本文の圧縮前の長さが実データと一致しない ZIP を拒否する", async () => {
  const zip = await documentArchive().generateAsync({ type: "nodebuffer" });
  const filename = "word/document.xml";
  const centralNameOffset = zip.lastIndexOf(filename);
  // PKWARE APPNOTE 4.3.12 のファイル名は固定長ヘッダーの直後にある。
  const uncompressedSizeOffset = centralNameOffset - 46 + 24;
  zip.writeUInt32LE(
    zip.readUInt32LE(uncompressedSizeOffset) + 1,
    uncompressedSizeOffset,
  );
  await expect(async () => {
    await wordArchive(Uint8Array.from(zip).buffer);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});

it("1つの要素にある属性が多すぎる文書を止める", async () => {
  const attributes = Array.from(
    { length: 129 },
    (_, index) => `data-${index}="a"`,
  );
  const input = await documentArchive(
    `<w:p ${attributes.join(" ")}/>`,
  ).generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toThrow(RangeError);
});

it.each([
  ["閉じていないコメント", "<!--"],
  ["引用符が閉じていない属性", '<w:document name="'],
  ["開始タグが閉じていない要素", "<w:document"],
  ["対応する開始タグがない終了タグ", "</w:document>"],
  ["対応する終了タグがない開始タグ", "<w:document>"],
  ["UTF-8 として読めない文書", new Uint8Array([0xff, 0xff, 0xff])],
])("%sを外部に文書の内容を出さずに拒否する", async (_case, contents) => {
  const input = await documentArchive()
    .file("word/document.xml", contents)
    .generateAsync({ type: "arraybuffer" });
  await expect(async () => {
    await wordArchive(input);
  }).rejects.toMatchObject({ name: "Error", message: "" });
});
it("本文の1バイトが変わった ZIP を修復扱いで配布しない", async () => {
  const input = await documentArchive(
    "<w:p><w:r><w:t>Project A</w:t></w:r></w:p>",
  ).generateAsync({ type: "arraybuffer", compression: "STORE" });
  const bytes = Buffer.from(input);
  const at = bytes.indexOf("Project A");
  expect(at).toBeGreaterThan(0);
  bytes[at + 8] = 66;
  await expect(wordArchive(input)).rejects.toThrow(Error);
});
it.each(["vanish", "webHidden"])(
  "非表示書式 %s がある文書で隠れた本文を露出させない",
  async (tag) => {
    const input = await documentArchive(
      "<w:p><w:r><w:rPr><w:" + tag + "/></w:rPr><w:t>控え</w:t></w:r></w:p>",
    ).generateAsync({ type: "arraybuffer" });
    await expect(wordArchive(input)).rejects.toMatchObject({
      name: "HiddenTextError",
    });
  },
);
it("スタイルで指定した隠し文字も変換から保護する", async () => {
  const input = await documentArchive()
    .file(
      "word/styles.xml",
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Private"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>',
    )
    .generateAsync({ type: "arraybuffer" });
  await expect(wordArchive(input)).rejects.toMatchObject({
    name: "HiddenTextError",
  });
});
it("段落記号だけを隠すスタイル区切りは本文を取り込む", async () => {
  const input = await documentArchive(
    "<w:p><w:pPr><w:rPr><w:specVanish/></w:rPr></w:pPr><w:r><w:t>記録</w:t></w:r></w:p>",
  ).generateAsync({ type: "arraybuffer" });
  const buffer = Buffer.from(await wordArchive(input));
  expect((await mammoth.extractRawText({ buffer })).value.trim()).toBe("記録");
});
it.each(["checked", "default"])(
  "Word 旧形式のチェック欄の %s が off なら未チェックで取り込む",
  async (property) => {
    const input = await documentArchive(
      `<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Status"/><w:checkBox><w:sizeAuto/><w:${property} w:val="off"/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> 出荷</w:t></w:r></w:p>`,
    ).generateAsync({ type: "arraybuffer" });
    const buffer = Buffer.from(await wordArchive(input));
    const { value } = await mammoth.convertToHtml({ buffer });
    expect(value).toContain('<input type="checkbox" /> 出荷');
  },
);
it("単純フィールドのリンクは参照先や式を出力せず表示名を残す", async () => {
  const input = await documentArchive(
    '<w:p><w:fldSimple w:instr="HYPERLINK &quot;https://example.invalid/guide&quot;"><w:r><w:t>参照先の名前</w:t></w:r></w:fldSimple></w:p>',
  ).generateAsync({ type: "arraybuffer" });
  const buffer = Buffer.from(await wordArchive(input));
  const { value } = await mammoth.convertToHtml({ buffer });
  expect(value).toBe("<p>参照先の名前</p>");
});
it("ルビの読みを除いても元の漢字を本文に残す", async () => {
  const input = await documentArchive(
    "<w:p><w:r><w:t>提出先は</w:t><w:ruby><w:rt><w:r><w:t>とうきょう</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>東京</w:t></w:r></w:rubyBase></w:ruby><w:t>です。</w:t></w:r></w:p>",
  ).generateAsync({ type: "arraybuffer" });
  const buffer = Buffer.from(await wordArchive(input));
  expect((await mammoth.extractRawText({ buffer })).value.trim()).toBe(
    "提出先は東京です。",
  );
});
it("左端のセルを省略した行で金額を別の列に移さない", async () => {
  const cell = (text: string) =>
    "<w:tc><w:p><w:r><w:t>" + text + "</w:t></w:r></w:p></w:tc>";
  const input = await documentArchive(
    "<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>" +
      cell("入金") +
      cell("出金") +
      '</w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' +
      cell("100万円") +
      "</w:tr></w:tbl>",
  ).generateAsync({ type: "arraybuffer" });
  const buffer = Buffer.from(await wordArchive(input));
  expect((await mammoth.convertToHtml({ buffer })).value).toContain(
    "<td></td><td><p>100万円</p></td>",
  );
});
it("Word の復帰文字で区切られた行をつなげない", async () => {
  const input = await documentArchive(
    "<w:p><w:r><w:t>注</w:t><w:cr/><w:t>手順</w:t></w:r></w:p>",
  ).generateAsync({ type: "arraybuffer" });
  const buffer = Buffer.from(await wordArchive(input));
  expect((await mammoth.convertToHtml({ buffer })).value).toMatch(
    /注<br\s*\/>手順/,
  );
});
it.each(["10001", "1.5", "-1"])(
  "先頭の空欄数が不正な表は誤った列位置で取り込まない (%s)",
  async (count) => {
    const input = await documentArchive(
      '<w:tbl><w:tr><w:trPr><w:gridBefore w:val="' +
        count +
        '"/></w:trPr><w:tc><w:p/></w:tc></w:tr></w:tbl>',
    ).generateAsync({ type: "arraybuffer" });
    await expect(wordArchive(input)).rejects.toThrow(RangeError);
  },
);
it("基底文字のないルビから推測で本文を作らない", async () => {
  const input = await documentArchive(
    "<w:p><w:r><w:ruby><w:rt><w:r><w:t>よみ</w:t></w:r></w:rt></w:ruby></w:r></w:p>",
  ).generateAsync({ type: "arraybuffer" });
  await expect(wordArchive(input)).rejects.toThrow(Error);
});
