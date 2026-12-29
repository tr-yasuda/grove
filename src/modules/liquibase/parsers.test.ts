import { expect, it } from "vitest";
import { parseXmlChangelog } from "./xml.ts";
import { parseYamlChangelog } from "./yaml.ts";

it("XML の名前空間・文字参照・CDATA と SQL の宣言位置を保持する", () => {
  const source = `\ufeff<?xml version="1.0"?>\r\n<l:databaseChangeLog xmlns:l="http://www.liquibase.org/xml/ns/dbchangelog">\r\n  <l:changeSet author="A&#32;&amp;&#x1F332;" id="c" logicalFilePath="legacy.xml">\r\n    <l:sql><![CDATA[SELECT 'a&b';]]></l:sql>\r\n    <l:sqlFile path="a.sql"/>\r\n    <l:rollback><l:sqlFile path="b.sql"/></l:rollback>\r\n  </l:changeSet>\r\n</l:databaseChangeLog><!-- End -->`;
  const [entry] = parseXmlChangelog(source).entries;
  expect(entry.attributes.get("author")).toBe("A &🌲");
  expect(entry.line).toBe(3);
  expect(entry.signature).toContain("SELECT 'a&b';");
  expect(entry.signature).not.toContain("legacy.xml");
  expect(
    entry.sqlFiles.map((file) => [file.line, file.attributes.get("path")]),
  ).toEqual([
    [5, "a.sql"],
    [6, "b.sql"],
  ]);
});

it.each([
  '<!DOCTYPE databaseChangeLog [<!ENTITY local "value">]><databaseChangeLog/>',
  '<databaseChangeLog><changeSet author="&unknown;"/></databaseChangeLog>',
  '<databaseChangeLog><changeSet author="&#x110000;"/></databaseChangeLog>',
  "<databaseChangeLog/><after/>",
  "<databaseChangeLog/>broken",
  "<databaseChangeLog>stray text</databaseChangeLog>",
  "<wrong/>",
])("不正な XML を空の定義として扱わない (%#)", (source) => {
  expect(() => parseXmlChangelog(source)).toThrow(/\S/);
});

it("XML の対応外の変更と内容付き include を明示的に診断できる", () => {
  const source = `<databaseChangeLog xmlns:ext="urn:extension">
  <changeSet id="a" author="s"><ext:versioned/></changeSet>
  <include file="a.xml">unexpected body</include>
</databaseChangeLog>`;
  expect(
    parseXmlChangelog(source).entries.map(({ unsupported }) => unsupported),
  ).toEqual([true, true]);
});

it.each([
  "databaseChangeLog: []\nother: 1",
  "databaseChangeLog: {}",
  "databaseChangeLog: [broken]",
  "databaseChangeLog: [{logicalFilePath: one}, {logicalFilePath: two}]",
  "databaseChangeLog: [{logicalFilePath: null}]",
  "databaseChangeLog: [{changeSet: {id: 1, id: 2}}]",
  "databaseChangeLog: [{changeSet: {1: test}}]",
  "databaseChangeLog: [&definition {changeSet: *definition}]",
  "databaseChangeLog: [{changeSet: !custom data}]",
  "databaseChangeLog: [{changeSet: {date: 2026-10-10}}]",
  "databaseChangeLog: [{changeSet: {value: .inf}}]",
])("不正または対応外の YAML を空の定義として扱わない (%#)", (source) => {
  expect(() => parseYamlChangelog(source)).toThrow("Invalid Liquibase YAML");
});

it("YAML の外部 rollback 参照と複合 include 属性に対応外の印を付ける", () => {
  const source = `databaseChangeLog:
  - changeSet:
      id: one
      author: a
      rollback: {changeSetId: zero, changeSetAuthor: a}
  - include:
      file: [one.xml, two.xml]
`;
  expect(
    parseYamlChangelog(source).entries.map(({ unsupported }) => unsupported),
  ).toEqual([true, true]);
});
