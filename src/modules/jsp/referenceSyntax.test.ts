import { expect, test } from "vitest";
import { jspReferenceAt } from "./referenceSyntax.ts";

const namespace = "http://java.sun.com/JSP/Page";

function beanAt(source: string, path = "/orders.jsp", descriptor?: string) {
  const cursor = source.indexOf("│");
  return jspReferenceAt(
    path,
    source.replace("│", ""),
    cursor,
    descriptor,
    "bean",
  );
}

test.each([
  [
    '<jsp:useBean id="order" class="shop.│Order" type="shop.Purchasable"/>',
    "class",
    "shop.Order",
  ],
  [
    '<jsp:useBean id="order" class="shop.Order" type="shop.│Purchasable"/>',
    "type",
    "shop.Purchasable",
  ],
  [
    '<jsp:useBean id="order" type="shop.│Purchasable" scope="request"/>',
    "type",
    "shop.Purchasable",
  ],
  [
    '<jsp:useBean id="order" beanName="<%= bean() %>" type="shop.│Purchasable"/>',
    "type",
    "shop.Purchasable",
  ],
  [
    '<jsp:useBean id="order" beanName="${bean.name}" type="shop.│Purchasable"/>',
    "type",
    "shop.Purchasable",
  ],
  [
    '<!-- <jsp:useBean id="order" class="shop.│Order">注文</jsp:useBean> -->',
    "class",
    "shop.Order",
  ],
  [
    '<jsp:useBean id="order" class="shop.Outer\\│$Inner"/>',
    "class",
    "shop.Outer$Inner",
  ],
])("標準 JSP の値から選んだ属性を読む（%s）", (source, attribute, value) => {
  expect(beanAt(source)).toEqual({ kind: "found", attribute, value });
});

test.each([
  '<jsp:useBean id="order" type="shop.Order" beanName="${bean.│name}"/>',
  '<jsp:useBean id="order" │class="shop.Order"/>',
  '<jsp:useBean id="order" class="shop.Order│"/>',
  '<jsp:useBean id="order" class="${bean.│class}"/>',
  '<jsp:useBean id="order" class="<%= bean│() %>"/>',
  '<jsp:useBean id="order" class="shop.│Order" class="shop.Other"/>',
  '<jsp:useBean id="order" class="shop.│Order" beanName="shop.NotAClass"/>',
  '<jsp:useBean id="shop.│Order" type="shop.Order"/>',
  '<%-- <jsp:useBean id="order" class="shop.│Order"/> --%>',
  '<% String sample = \'<jsp:useBean id="order" class="shop.│Order"/>\'; %>',
  '<page:useBean id="order" class="shop.│Order"/>',
])("標準 JSP で静的な型参照以外を拾わない（%s）", (source) => {
  expect(beanAt(source)).toEqual({ kind: "noReference" });
});

test("JSPX で再束縛した名前空間と XML の文字参照を解釈する", () => {
  const source = `<page xmlns:web="${namespace}">
  <other xmlns:web="urn:example">
    <web:useBean id="other" class="shop.Other"/>
    <body xmlns:web="${namespace}">
      <web:useBean id="order" beanName="${"${bean.name}"}" type="shop.│Ord&#101;r">注文</web:useBean>
    </body>
  </other>
</page>`;
  expect(beanAt(source, "/order.jspx")).toEqual({
    kind: "found",
    attribute: "type",
    value: "shop.Order",
  });
  expect(
    beanAt(
      source,
      "/order.jsp",
      `<web-app><jsp-config><jsp-property-group>
    <url-pattern>*.jsp</url-pattern><is-xml>true</is-xml>
  </jsp-property-group></jsp-config></web-app>`,
    ),
  ).toEqual({
    kind: "found",
    attribute: "type",
    value: "shop.Order",
  });
});

test.each([
  '<nested xmlns:web="urn:other"><web:useBean id="order" class="shop.│Order"/></nested>',
  '<!-- <web:useBean id="order" class="shop.│Order"/> -->',
  '<![CDATA[<web:useBean id="order" class="shop.│Order"/>]]>',
  '<web:scriptlet><web:useBean id="order" class="shop.│Order"/></web:scriptlet>',
  '<web:useBean id="order" web:type="shop.│Order"/>',
  '<web:useBean id="order" type="${bean.│type}"/>',
])("JSPX で標準アクションの型属性以外を拾わない（%s）", (contents) => {
  expect(
    beanAt(`<page xmlns:web="${namespace}">${contents}</page>`, "/order.jspx"),
  ).toEqual({
    kind: contents.startsWith("<web:scriptlet>")
      ? "unsupportedTagBody"
      : "noReference",
  });
});

test("EL を無効にした JSP ではバックスラッシュ付きのドル記号を型名に置き換えない", () => {
  const usage = '<jsp:useBean id="order" class="shop.Outer\\│$Inner"/>';
  expect(beanAt('<%@ page isELIgnored="true" %>' + usage)).toEqual({
    kind: "noReference",
  });
  expect(
    beanAt(
      usage,
      "/order.jsp",
      `<web-app><jsp-config><jsp-property-group>
    <url-pattern>*.jsp</url-pattern><el-ignored>true</el-ignored>
  </jsp-property-group></jsp-config></web-app>`,
    ),
  ).toEqual({
    kind: "noReference",
  });
});

test("JSPX で TLD の有無を確かめられない名前空間の本文から Bean に移動しない", () => {
  const source = `<page xmlns:web="${namespace}" xmlns:demo="urn:demo">
  <demo:literal><web:useBean id="order" class="shop.│Order"/></demo:literal>
</page>`;
  expect(beanAt(source, "/order.jspx")).toEqual({ kind: "unsupportedTagBody" });
});

test("静的 include のある JSP では翻訳単位の EL の設定を推測して引用を外さない", () => {
  const usage = '<jsp:useBean id="order" class="shop.Outer\\│$Inner"/>';
  const page = '<%@ include file="header.jspf" %>' + usage;
  expect(beanAt(page)).toEqual({ kind: "noReference" });
  expect(beanAt('<%@ page isELIgnored="false" %>' + page)).toEqual({
    kind: "found",
    attribute: "class",
    value: "shop.Outer$Inner",
  });
});

test("静的 include で EL の有効性が変わり得る場合は両方で同じ Bean 属性を選ぶ", () => {
  const configuration = `<web-app><jsp-config><jsp-property-group>
    <url-pattern>*.jsp</url-pattern><el-ignored>true</el-ignored>
  </jsp-property-group></jsp-config></web-app>`;
  const directive = '<%@ include file="settings.jspf" %>\n';
  const usage = '<jsp:useBean id="order" class="shop.Outer│$Inner"/>';
  const expression = "${'" + usage + "'}";
  expect(beanAt(directive + expression, "/order.jsp", configuration)).toEqual({
    kind: "noReference",
  });
  expect(beanAt(directive + usage, "/order.jsp", configuration)).toEqual({
    kind: "found",
    attribute: "class",
    value: "shop.Outer$Inner",
  });
  expect(beanAt(directive + "${'<jsp:scriptlet>'}\n" + usage)).toEqual({
    kind: "noReference",
  });
});

test("ページ指示の終了タグの名前が一致するときだけ EL の無効化を反映する", () => {
  const usage = '<jsp:useBean id="order" class="shop.Outer\\│$Inner"/>';
  const page = '<jsp:directive.page isELIgnored="true">\n';
  expect(beanAt(page + "</jsp:directive.page >" + usage).kind).toBe(
    "noReference",
  );
  for (const close of ["directive.include", "directiveXpage"]) {
    expect(beanAt(page + `</jsp:${close}>` + usage).kind).toBe("found");
  }
});
