import { expect, test } from "vitest";
import { readServletMappings } from "./descriptor.ts";

test("XML の名前空間と文字参照を読み、BOM・CRLF・同じ行の要素を元の位置に対応付ける", () => {
  const source = [
    '\ufeff<?xml version="1.0"?>',
    '<j:web-app xmlns:j="https://jakarta.ee/xml/ns/jakartaee" xmlns:x="urn:other">',
    "  <!-- <!DOCTYPE web-app><j:servlet-mapping/> -->",
    "  <?hint <j:servlet-mapping/>?>",
    "  <j:description><![CDATA[<j:servlet-mapping/>]]></j:description>",
    "  <x:servlet-mapping><x:url-pattern>/ignored</x:url-pattern></x:servlet-mapping>",
    "  <j:servlet>",
    "    <j:servlet-name>Orders</j:servlet-name>",
    "    <j:servlet-class>example.Orders</j:servlet-class>",
    "  </j:servlet>",
    "  <j:servlet-mapping>",
    "    <j:servlet-name> Ord&#101;rs </j:servlet-name>",
    "    <j:url-pattern>/ord&#101;rs/*</j:url-pattern><j:url-pattern/>",
    "    <j:url-pattern>/</j:url-pattern>",
    "  </j:servlet-mapping>",
    "</j:web-app>",
  ].join("\r\n");
  const result = readServletMappings(source);
  expect(result).toMatchObject({
    kind: "mappings",
    rows: [
      {
        pattern: { value: "/orders/*", line: 13, column: 5 },
        patternKind: "path",
        duplicatePattern: false,
        mappingName: { value: "Orders", line: 12, column: 5 },
        servlet: {
          kind: "declared",
          name: { value: "Orders", line: 8, column: 5 },
          target: {
            kind: "class",
            entry: { value: "example.Orders", line: 9, column: 5 },
          },
        },
      },
      { pattern: { value: "", line: 13, column: 50 }, patternKind: "root" },
      { pattern: { value: "/", line: 14, column: 5 }, patternKind: "default" },
    ],
  });
});

test("重複したパターン、重複した宣言、JSP、未解決の名前、無効な指定を区別する", () => {
  const result = readServletMappings(`<web-app>
    <servlet><servlet-name>page</servlet-name><jsp-file>/view.jsp</jsp-file></servlet>
    <servlet><servlet-name>collision</servlet-name><servlet-class>app.First</servlet-class></servlet>
    <servlet><servlet-name>collision</servlet-name><servlet-class>app.Second</servlet-class></servlet>
    <servlet><servlet-name>empty</servlet-name></servlet>
    <servlet><servlet-name>both</servlet-name><servlet-class>app.A</servlet-class><jsp-file>/a.jsp</jsp-file></servlet>
    <servlet><servlet-name>badClass</servlet-name><servlet-class>../A</servlet-class></servlet>
    <servlet><servlet-name>badJsp</servlet-name><jsp-file>A.jsp</jsp-file></servlet>
    <servlet-mapping><servlet-name>page</servlet-name><url-pattern>*.jsp</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>collision</servlet-name><url-pattern>*.jsp</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>ghost</servlet-name><url-pattern>/ghost</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>empty</servlet-name><url-pattern> /space</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>both</servlet-name><url-pattern>/bad&#10;pattern</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>badClass</servlet-name><url-pattern>*.a/b</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>badJsp</servlet-name><url-pattern>/bad/*.ext</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name/><url-pattern><extra/></url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>page</servlet-name></servlet-mapping>
  </web-app>`);
  expect(result).toMatchObject({
    kind: "mappings",
    rows: [
      {
        patternKind: "extension",
        duplicatePattern: true,
        servlet: {
          kind: "declared",
          target: { kind: "jsp", entry: { value: "/view.jsp" } },
        },
      },
      {
        patternKind: "extension",
        duplicatePattern: true,
        servlet: { kind: "duplicate" },
      },
      {
        patternKind: "exact",
        duplicatePattern: false,
        servlet: { kind: "missing" },
      },
      {
        patternKind: "exact",
        duplicatePattern: false,
        pattern: { value: "/space" },
        servlet: { kind: "declared", target: { kind: "missing" } },
      },
      {
        patternKind: "invalid",
        servlet: { kind: "declared", target: { kind: "invalid" } },
      },
      {
        patternKind: "extension",
        servlet: { kind: "declared", target: { kind: "invalidClass" } },
      },
      {
        patternKind: "exact",
        servlet: { kind: "declared", target: { kind: "invalidJsp" } },
      },
      { patternKind: "invalid", servlet: { kind: "invalidName" } },
      { patternKind: "missing" },
    ],
  });
});

test.each([
  ['<!DOCTYPE web-app SYSTEM "file:///absent"><web-app/>', "doctype"],
  ["<web-app><servlet></web-app>", "syntax"],
  ["<web-app/><web-app/>", "syntax"],
  ["<web-app xmlns='urn:foreign'/>", "notWebApp"],
  ["<web-fragment/>", "notWebApp"],
  ["<web-app>" + "界".repeat(200_000) + "</web-app>", "tooLarge"],
  ["<web-app>" + "<servlet-mapping/>".repeat(513) + "</web-app>", "tooMany"],
])("解析できない文書を状態 %s として返す", (source, kind) => {
  expect(readServletMappings(source)).toEqual({ kind });
});

test.each([
  "http://java.sun.com/xml/ns/j2ee",
  "http://java.sun.com/xml/ns/javaee",
  "http://xmlns.jcp.org/xml/ns/javaee",
])("Java EE の名前空間 %s にあるマッピングを読む", (namespace) => {
  expect(
    readServletMappings(
      `<web-app xmlns="${namespace}"><servlet-mapping><servlet-name>legacy</servlet-name><url-pattern>/OLD</url-pattern></servlet-mapping></web-app>`,
    ),
  ).toMatchObject({
    kind: "mappings",
    rows: [{ pattern: { value: "/OLD" }, servlet: { kind: "missing" } }],
  });
});

test("不正な Servlet 宣言にも同じ名前が書かれている場合は宣言先を決めない", () => {
  expect(
    readServletMappings(`<web-app>
    <servlet><servlet-name>orders</servlet-name><servlet-name>archive</servlet-name><servlet-class>app.Shadow</servlet-class></servlet>
    <servlet><servlet-name>orders</servlet-name><servlet-class>app.Orders</servlet-class></servlet>
    <servlet-mapping><servlet-name>orders</servlet-name><url-pattern>/orders</url-pattern></servlet-mapping>
    <servlet-mapping><servlet-name>archive</servlet-name><url-pattern>/archive</url-pattern></servlet-mapping>
  </web-app>`),
  ).toMatchObject({
    kind: "mappings",
    rows: [
      { servlet: { kind: "duplicate" } },
      { servlet: { kind: "invalidDeclaration" } },
    ],
  });
});

test("コメントが閉じていない場合も XML の構文エラーにする", () => {
  expect(readServletMappings("<web-app><!--")).toEqual({ kind: "syntax" });
});

test("境界の XML 空白を除いた URL を分類・照合し、URL と JSP の内側の空白を保つ", () => {
  const result = readServletMappings(`<web-app>
    <servlet><servlet-name>order  page</servlet-name><jsp-file> /view  one.jsp </jsp-file></servlet>
    <servlet-mapping>
      <servlet-name> order  page </servlet-name>
      <url-pattern>
        /orders/*
      </url-pattern>
      <url-pattern>/orders/*</url-pattern>
      <url-pattern> / </url-pattern>
      <url-pattern> &#9; </url-pattern>
      <url-pattern>/all  orders</url-pattern>
      <url-pattern>/bad&#13;pattern</url-pattern>
    </servlet-mapping>
  </web-app>`);
  expect(result).toMatchObject({
    kind: "mappings",
    rows: [
      {
        pattern: { value: "/orders/*", line: 5 },
        patternKind: "path",
        duplicatePattern: true,
        servlet: {
          kind: "declared",
          name: { value: "order  page" },
          target: { kind: "jsp", entry: { value: "/view  one.jsp" } },
        },
      },
      {
        pattern: { value: "/orders/*", line: 8 },
        patternKind: "path",
        duplicatePattern: true,
      },
      { pattern: { value: "/", line: 9 }, patternKind: "default" },
      { pattern: { value: "", line: 10 }, patternKind: "root" },
      { pattern: { value: "/all  orders", line: 11 }, patternKind: "exact" },
      { patternKind: "invalid" },
    ],
  });
});
