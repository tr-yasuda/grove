import { tr } from "../../shared/ja.ts";

export const groovySnippets = [
  {
    name: "each_item",
    purpose: tr("要素を順に処理", "Iterate over items"),
    body: "{{1:items}}.each { {{2:item}} ->\n\t{{0}}\n}",
  },
  {
    name: "filter_items",
    purpose: tr("条件に合う要素を取り出す", "Filter items"),
    body: "def {{1:matching}} = {{2:items}}.findAll {\n\t{{3:it != null}}\n}{{0}}",
  },
  {
    name: "if_null",
    purpose: tr("null の場合に処理", "Handle a null value"),
    body: "if ({{1:value}} == null) {\n\t{{0}}\n}",
  },
  {
    name: "if_not_null",
    purpose: tr("null でなければ処理", "Handle a non-null value"),
    body: "if ({{1:value}} != null) {\n\t{{0}}\n}",
  },
];
