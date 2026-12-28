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
