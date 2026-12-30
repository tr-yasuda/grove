import { expect, it } from "vitest";
import { readFaceletsValues } from "./document.ts";

it("接頭辞の綴りより要素の名前空間を使い、読取と書込を区別する", () => {
  const source = `<!DOCTYPE html >
<html xmlns:f="jakarta.faces.html">
  <f:inputText value="#{ checkout . email }"/>
  <f:outputText value="&#35;{checkout.URL}"/>
  <f:outputText xmlns:f="urn:elsewhere" value="#{checkout.foreign}"/>
  <outputText xmlns="jakarta.faces.html" value="#{checkout.defaultNamespace}"/>
  <f:outputText f:value="#{checkout.qualifiedAttribute}"/>
  <f:commandButton value="#{checkout.button}"/>
  <f:outputText value="#{checkout.email} suffix"/>
  <f:outputText value="${"$"}{checkout.email}"/>
  <f:outputText value="#{checkout.getEmail()}"/>
  <f:outputText value="#{checkout.address.email}"/>
  <f:outputText value="#{checkout['email']}"/>
  <!-- <f:inputText value="#{checkout.comment}"/> -->
  <![CDATA[<!DOCTYPE html SYSTEM 'ignored'> <f:inputText value="#{checkout.data}"/>]]>
</html>`;
  expect(readFaceletsValues(source)).toEqual({
    kind: "values",
    references: [
      {
        element: "f:inputText",
        expression: "#{ checkout . email }",
        bean: "checkout",
        property: "email",
        writable: true,
      },
      {
        element: "f:outputText",
        expression: "#{checkout.URL}",
        bean: "checkout",
        property: "URL",
        writable: false,
      },
      {
        element: "outputText",
        expression: "#{checkout.defaultNamespace}",
        bean: "checkout",
        property: "defaultNamespace",
        writable: false,
      },
    ],
  });
});

it("value の式の外側に空白がある入力欄は書込候補にしない", () => {
  const source = `<html xmlns:h="jakarta.faces.html">
  <h:inputText value=" #{checkout.email}"/>
  <h:inputText value="#{checkout.email} "/>
  <h:inputText value="#{checkout.email}&#10;"/>
  <h:inputText value="#{checkout.email}"/>
</html>`;
  const result = readFaceletsValues(source);
  expect(result.kind).toBe("values");
  if (result.kind !== "values") throw Error("式を読み取れませんでした。");
  expect(
    result.references.map(({ expression, writable }) => [expression, writable]),
  ).toEqual([["#{checkout.email}", true]]);
});

it("祖先の繰り返し変数、Facelets の引数、EL の暗黙オブジェクトから Bean へ誘導しない", () => {
  const source = `<ui:composition xmlns:h="jakarta.faces.html" xmlns:ui="jakarta.faces.facelets" xmlns:c="jakarta.tags.core">
  <ui:param name="argument" value="#{other.bean}"/>
  <ui:repeat var="checkout" varStatus="status">
    <h:inputText value="#{checkout.email}"/>
    <h:outputText value="#{status.index}"/>
    <h:outputText value="#{available.title}"/>
  </ui:repeat>
  <c:forEach var="row"><h:outputText value="#{row.title}"/></c:forEach>
  <h:dataTable var="product"><h:outputText value="#{product.title}"/></h:dataTable>
  <h:outputText value="#{argument.title}"/>
  <h:outputText value="#{param.title}"/>
  <h:outputText value="#{true.title}"/>
  <h:outputText value="#{checkout.email}"/>
</ui:composition>`;
  const result = readFaceletsValues(source);
  expect(result.kind).toBe("values");
  if (result.kind !== "values") throw Error("式を読み取れませんでした。");
  expect(result.references.map(({ expression }) => expression)).toEqual([
    "#{available.title}",
    "#{checkout.email}",
  ]);
});

it.each([
  '<!DOCTYPE html SYSTEM "file:///unavailable.dtd"><html/>',
  '<!DOCTYPE html PUBLIC "-//Test//EN" "http://127.0.0.1/example.dtd"><html/>',
  '<!DOCTYPE html [<!ENTITY local "value">]><html>&local;</html>',
  "<?other-incomplete",
  "<html><x></html>",
])("不明な DTD または不正な XML の宣言へ移動しない (%s)", (source) => {
  expect(readFaceletsValues(source)).toEqual({ kind: "syntax" });
});

it("文字数が制限内でも UTF-8 のバイト数が上限を超えると解析しない", () => {
  expect(readFaceletsValues("節".repeat(180_000))).toEqual({
    kind: "tooLarge",
  });
});

it("式の件数が上限を超えると候補一覧を返さない", () => {
  const source =
    '<html xmlns:h="jakarta.faces.html">' +
    '<h:outputText value="#{checkout.email}"/>'.repeat(513) +
    "</html>";
  expect(readFaceletsValues(source)).toEqual({ kind: "tooManyReferences" });
});

it("ui:composition 内の式だけを探し、タグが公開した同名の変数を Bean に対応させない", () => {
  const source = `<html xmlns:h="jakarta.faces.html" xmlns:layout="http://xmlns.jcp.org/jsf/facelets"
    xmlns:c="jakarta.tags.core" xmlns:old="http://java.sun.com/jsp/jstl/core"
    xmlns:jcp="http://xmlns.jcp.org/jsp/jstl/core" xmlns:f="jakarta.faces.core">
  <h:inputText value="#{outside.email}"/>
  <c:set var="inside" value="discarded"/>
  <h:dataTable var="inside">
  <layout:composition template="layout.xhtml">
    <c:if var="checkout" test="true"/>
    <old:set var="oldAlias" value="value"/>
    <jcp:set var="jcpAlias" value="value"/>
    <c:catch var="failure"/>
    <f:loadBundle var="messages" basename="orders.messages"/>
    <h:inputText value="#{checkout.email}"/>
    <h:inputText value="#{oldAlias.email}"/>
    <h:inputText value="#{jcpAlias.email}"/>
    <h:inputText value="#{failure.message}"/>
    <h:inputText value="#{messages.title}"/>
    <h:inputText value="#{inside.email}"/>
  </layout:composition>
  </h:dataTable>
  <h:inputText value="#{after.email}"/>
</html>`;
  const result = readFaceletsValues(source);
  expect(result.kind).toBe("values");
  if (result.kind !== "values") throw Error("式を読み取れませんでした。");
  expect(result.references.map(({ bean }) => bean)).toEqual(["inside"]);
});

it.each(["#{names.current}", "${names.current}"])(
  "タグが公開する変数名を実行時に決める場合は同名の Bean を除外できない (%s)",
  (name) => {
    const source = `<html xmlns:h="jakarta.faces.html" xmlns:c="jakarta.tags.core">
      <c:set var="${name}" value="value"/>
      <h:inputText value="#{checkout.email}"/>
    </html>`;
    expect(readFaceletsValues(source)).toEqual({
      kind: "values",
      references: [],
    });
  },
);

it("256 階層の値式を検出し、上限より深い XHTML では深さを通知する", () => {
  const sourceAtDepth = (depth: number) =>
    '<html xmlns:h="jakarta.faces.html">' +
    "<x>".repeat(depth - 2) +
    '<h:outputText value="#{checkout.email}"/>' +
    "</x>".repeat(depth - 2) +
    "</html>";
  expect(readFaceletsValues(sourceAtDepth(256))).toMatchObject({
    kind: "values",
    references: [{ expression: "#{checkout.email}" }],
  });
  expect(readFaceletsValues(sourceAtDepth(257))).toEqual({ kind: "tooDeep" });
});

it("容量上限内の 30,000 階層でも深さを通知する", () => {
  const source =
    '<html xmlns:h="jakarta.faces.html">' +
    "<x>".repeat(30_000) +
    '<h:outputText value="#{checkout.email}"/>' +
    "</x>".repeat(30_000) +
    "</html>";
  expect(readFaceletsValues(source)).toEqual({ kind: "tooDeep" });
});
