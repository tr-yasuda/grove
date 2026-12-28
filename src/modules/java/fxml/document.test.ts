import { expect, it } from "vitest";
import { readFxmlReferences } from "./document.ts";

it("FXML の属性から onAction の Java メソッド参照だけを読む", () => {
  const source = `<?xml version="1.0"?>
<?import example.OrderAction?>
<OrderAction xmlns:fx="http://javafx.com/fxml/1" fx:controller='example.OrderController' onAction="&#35;save">
  <!-- <Button onAction="#comment"/> -->
  <![CDATA[<!DOCTYPE Pane SYSTEM "a.dtd"><Button onAction="#example"/>]]>
  <Button fx:id='cancelButton'
          onAction='#cancel'/>
  <Button onAction="$expression"/>
  <Button onAction="##script"/>
  <Button onAction="#x" xmlns:onAction="urn:custom"/>
  <Button x:onAction="#foreign" xmlns:x="urn:custom"/>
</OrderAction>`;
  expect(readFxmlReferences(source)).toEqual({
    kind: "controller",
    name: "example.OrderController",
    actions: [
      { element: "OrderAction", id: null, name: "save" },
      { element: "Button", id: "cancelButton", name: "cancel" },
      { element: "Button", id: null, name: "x" },
    ],
  });
});

it.each([
  ["不正な XML", '<Pane xmlns:fx="http://javafx.com/fxml/1">', "syntax"],
  ["閉じていない処理命令", "<?import sample.Pane", "syntax"],
  ["DTD", '<!DOCTYPE Pane SYSTEM "file:///never-read.dtd"><Pane/>', "syntax"],
  [
    "異なる名前空間",
    '<Pane xmlns:fx="urn:custom" fx:controller="example.OrderController"/>',
    "syntax",
  ],
  [
    "不正なクラス名",
    '<Pane xmlns:fx="http://javafx.com/fxml" fx:controller="../OrderController"/>',
    "syntax",
  ],
  [
    "プログラムで設定するコントローラー",
    '<Pane xmlns:fx="http://javafx.com/fxml/1" onAction="#save"/>',
    "noController",
  ],
  [
    "入れ子のコントローラー",
    '<Pane xmlns:fx="http://javafx.com/fxml/1"><Pane fx:controller="example.OrderController"/></Pane>',
    "noController",
  ],
  ["UTF-8 での入力上限", "節".repeat(180_000), "tooLarge"],
  [
    "参照件数の上限",
    '<Pane xmlns:fx="http://javafx.com/fxml/1" fx:controller="example.OrderController">' +
      '<Item onAction="#repeated"/>'.repeat(513) +
      "</Pane>",
    "tooManyActions",
  ],
])("%sを区別して Java への参照を返さない", (_label, source, kind) => {
  expect(readFxmlReferences(source)).toEqual({ kind });
});

it("コメント内の DOCTYPE で本文を拒否せず、Java のバイナリ名を保つ", () => {
  expect(
    readFxmlReferences(`<!-- <!DOCTYPE Pane SYSTEM 'example'> -->
<Pane xmlns:fx="http://javafx.com/fxml" fx:controller="example.Order$Controller"/>`),
  ).toEqual({
    kind: "controller",
    name: "example.Order$Controller",
    actions: [],
  });
});
