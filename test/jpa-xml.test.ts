import { expect, it } from "vitest";
import { xmlJpaDeclarations } from "../src/modules/java/jpaXml.ts";

it("永続化ユニットとマッピング参照を、それぞれの XML 宣言行から読む", () => {
  const source = `<?xml version="1.0" encoding="UTF-8"?>
<j:persistence xmlns:j="https://jakarta.ee/xml/ns/persistence" version="3.2">
  <!-- <j:class>other.Order</j:class> -->
  <j:persistence-unit name="catalog">
    <j:mapping-file>mappings/orders.xml</j:mapping-file>
    <j:class>store.&#79;rder</j:class>
    <class xmlns="urn:other">other.Order</class>
  </j:persistence-unit>
</j:persistence>`.replaceAll("\n", "\r\n");
  expect(xmlJpaDeclarations(source)).toMatchObject({
    kind: "declarations",
    declarations: [
      { line: 4, kind: "persistence-unit", name: "catalog" },
      {
        line: 5,
        kind: "mapping-file",
        owner: "catalog",
        name: "mappings/orders.xml",
      },
      { line: 6, kind: "class", owner: "catalog", name: "store.Order" },
    ],
  });
});

it("ORM XML のパッケージ、テーブル、カラムを読み、metadata-complete の範囲を表示する", () => {
  const source = `<?xml version="1.0"?>
<entity-mappings xmlns="http://xmlns.jcp.org/xml/ns/persistence/orm" version="2.2">
  <persistence-unit-metadata>
    <xml-mapping-metadata-complete/>
  </persistence-unit-metadata>
  <package>store</package>
  <entity class="&#x4f;rder" name="Orders" metadata-complete="1">
    <table name="Orders &amp; History"/>
    <attributes>
      <id name="identifier"><column name="id"/></id>
      <basic name="status">
        <column
          name="new_status"/>
      </basic>
    </attributes>
  </entity>
  <entity class="archive.Order" metadata-complete="false"/>
</entity-mappings>`;
  expect(xmlJpaDeclarations(source)).toMatchObject({
    kind: "declarations",
    declarations: [
      { line: 4, kind: "xml-mapping-metadata-complete" },
      {
        line: 7,
        kind: "entity",
        owner: "store.Order",
        name: "Orders",
        metadataComplete: true,
      },
      {
        line: 8,
        kind: "table",
        owner: "store.Order",
        name: "Orders & History",
      },
      {
        line: 10,
        kind: "column",
        owner: "store.Order",
        member: "identifier",
        name: "id",
      },
      {
        line: 12,
        kind: "column",
        owner: "store.Order",
        member: "status",
        name: "new_status",
      },
      { line: 17, kind: "entity", owner: "archive.Order", name: "" },
    ],
  });
});

it("コメントと独自 XML をマッピングに含めず、DOCTYPE や複数のルートを拒否する", () => {
  expect(
    xmlJpaDeclarations(
      '<entity-mappings xmlns="urn:other"><entity class="Order"/></entity-mappings>',
    ),
  ).toEqual({ kind: "declarations", declarations: [] });
  expect(xmlJpaDeclarations("<!-- <!DOCTYPE comment> --><root/>")).toEqual({
    kind: "declarations",
    declarations: [],
  });
  for (const source of ["<!DOCTYPE example><root/>", "<root/><another/>"])
    expect(xmlJpaDeclarations(source)).toEqual({ kind: "syntax" });
});

it("CDATA と文字参照を宣言の値に読み、マークアップを含むクラス参照は除く", () => {
  const source = `<?xml version="1.0"?>
<persistence xmlns="https://jakarta.ee/xml/ns/persistence">
  <?ignore <!DOCTYPE sample> ?>
  <persistence-unit name="catalog">
    <class><![CDATA[store.Order]]></class>
    <mapping-file><![CDATA[maps/<!DOCTYPE example>.xml]]></mapping-file>
    <class><name>store.Other</name></class>
    <mapping-file>maps/file-&#x1f4e6;.xml</mapping-file>
  </persistence-unit>
</persistence>`;
  expect(xmlJpaDeclarations(source)).toMatchObject({
    kind: "declarations",
    declarations: [
      { kind: "persistence-unit", line: 4, name: "catalog" },
      { kind: "class", line: 5, owner: "catalog", name: "store.Order" },
      { kind: "mapping-file", line: 6, name: "maps/<!DOCTYPE example>.xml" },
      { kind: "mapping-file", line: 8, name: "maps/file-📦.xml" },
    ],
  });
});

it.each([
  "<root><!-- unclosed</root>",
  '<root attribute="&#0;"/>',
  '<root attribute="&#xD800;"/>',
  '<root attribute="&unknown;"/>',
])("不正な XML には宣言を返さない (%s)", (source) => {
  expect(xmlJpaDeclarations(source)).toEqual({ kind: "syntax" });
});

it("1 ファイルの宣言数と UTF-8 のバイト数を上限として扱う", () => {
  const header =
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm">\n';
  const declarations = Array.from(
    { length: 512 },
    (_, index) => `<entity class="Order${index}"/>\n`,
  ).join("");
  const footer = "</entity-mappings>";
  const atLimit = xmlJpaDeclarations(header + declarations + footer);
  expect(atLimit.kind).toBe("declarations");
  if (atLimit.kind !== "declarations")
    throw Error("宣言一覧を読めませんでした。");
  expect(atLimit.declarations).toHaveLength(512);
  expect(atLimit.declarations.at(-1)).toMatchObject({
    line: 513,
    owner: "Order511",
  });
  expect(
    xmlJpaDeclarations(
      header + declarations + '<entity class="Extra"/>' + footer,
    ),
  ).toEqual({ kind: "tooMany" });
  expect(
    xmlJpaDeclarations(`<!--${"é".repeat(256 * 1024)}-->` + header + footer),
  ).toEqual({ kind: "tooLarge" });
});

it("自己閉じルート後の文字、文字参照、CDATA を不正な構文として扱う", () => {
  const root =
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm" note="a > b"/>';
  for (const suffix of [
    "trailing text",
    "<!-- end -->trailing text",
    "<?done?>trailing text",
    "&#x20;",
    "<![CDATA[text]]>",
    "\u00a0",
  ]) {
    expect(xmlJpaDeclarations(root + suffix)).toEqual({ kind: "syntax" });
  }
});

it("自己閉じルート後に XML の空白・コメント・処理命令を置ける", () => {
  const source =
    '\ufeff<?xml version="1.0"?>\r\n' +
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm" note="a > b"/>' +
    " \t\r\n<!-- end --> <?done?> \r\n";
  expect(xmlJpaDeclarations(source)).toEqual({
    kind: "declarations",
    declarations: [],
  });
});

it.each([
  "<!--a--b-->",
  "<!--trailing--->",
  "<!--\u0000-->",
  "<??>",
  "<?1a?>",
  "<?note=abc?>",
  '<?xml version="1.0"?>',
  "<?XmL?>",
  "<?note \uffff?>",
])("末尾に置けないコメントまたは処理命令を構文エラーにする (%s)", (suffix) => {
  const root =
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"/>';
  expect(xmlJpaDeclarations(root + suffix)).toEqual({ kind: "syntax" });
});

it("末尾の処理命令は Unicode の名前と、引用符を含むデータを受理する", () => {
  const source =
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"/>' +
    "\r\n<!----><!-- a-b -->\r\n" +
    "<?𐀀処理0.1 Don't treat \"quoted\r\ntext <& as attributes?>" +
    '<?xml-stylesheet href="style.xsl"?>';
  expect(xmlJpaDeclarations(source)).toEqual({
    kind: "declarations",
    declarations: [],
  });
});

it("処理命令を本文中で無視し、その前後の値と宣言行を保つ", () => {
  const source = `<persistence xmlns="https://jakarta.ee/xml/ns/persistence">
  <persistence-unit name="orders">
    <class>store.<?comment Don't
      append this?>Order</class>
    <class>store.RecentOrder</class>
  </persistence-unit>
</persistence>`;
  expect(xmlJpaDeclarations(source)).toMatchObject({
    kind: "declarations",
    declarations: [
      { kind: "persistence-unit", line: 2, name: "orders" },
      { kind: "class", line: 3, name: "store.Order" },
      { kind: "class", line: 5, name: "store.RecentOrder" },
    ],
  });
});

it("ルート要素より前の CDATA を不正な構文として扱う", () => {
  const source =
    '<![CDATA[x]]><entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"/>';
  expect(xmlJpaDeclarations(source)).toEqual({ kind: "syntax" });
});
