import { expect, it } from "vitest";
import { singleRootHql } from "./hqlQuery.ts";

it.each([
  ["from CatalogBook", []],
  ["from CatalogBook where limit > 0 and where.title = :title", []],
  ["from CatalogBook where where is not null and where.title = :title", []],
  ["from CatalogBook where select = 1 and where.title = :title", []],
  ["from CatalogBook as b", []],
  ["select b.title FROM CatalogBook b where b.title = :pattern", ["title"]],
  [
    "from CatalogBook b where b.title ilike :pattern and b.id = ?1",
    ["title", "id"],
  ],
  [
    "from CatalogBook b where b.title = 'from CatalogBook b''s.name' /* b.secret */",
    ["title"],
  ],
  ['from CatalogBook b where b.title = "join b.name \\"example\\""', ["title"]],
  [
    "from CatalogBook b where b.publisher.name = :name or p.b.extra is null or :b.name is null",
    [],
  ],
  ["from CatalogBook b where b.tags[0] = :tag or b.title() = :title", []],
  ["from CatalogBook where title = :title", []],
  [
    "from CatalogBook b where (b.title = :title and b.id = :id)",
    ["title", "id"],
  ],
  ["from CatalogBook ب where ب.題名 is not null", ["題名"]],
  ["select extract(year from b.published) from CatalogBook b", ["published"]],
  ["select trim(leading 'x' from b.title) from CatalogBook b", ["title"]],
  ["select substring(b.title from 1) from CatalogBook b", ["title"]],
  ["select overlay(b.title placing 'x' from 2) from CatalogBook b", ["title"]],
  [
    "from CatalogBook b where b.title is not distinct from b.author",
    ["title", "author"],
  ],
  [
    "from CatalogBook b where b.title is distinct from b.author",
    ["title", "author"],
  ],
  ["from CatalogBook Book where book.title is null", []],
] as const)(
  "単一のエンティティと直接の属性を照合する %s",
  (query, attributes) => {
    expect(singleRootHql(query)).toEqual({
      entity: "CatalogBook",
      attributes: new Set(attributes),
    });
  },
);

it.each([
  "",
  "delete from CatalogBook b",
  "select 1",
  "select b from CatalogBook b join b.author a",
  "from CatalogBook join fetch author",
  "from CatalogBook b, Author a",
  "from CatalogBook b where exists (select 1 from Author a where a.id = b.id)",
  "from CatalogBook b union select b",
  "from CatalogBook as",
  "from CatalogBook b nonsense",
  "from shop.CatalogBook b",
  "from `CatalogBook` b",
  "from (CatalogBook b)",
  "from CatalogBook b where (b.title = :title",
  "from CatalogBook b where b.title = :title)",
  "from CatalogBook b where b.title = 'literal",
  "from CatalogBook b /* not closed",
  "from CatalogBook b -- comment",
  "from CatalogBook b;",
])("対象外の構文から宣言を推測しない %s", (query) => {
  expect(singleRootHql(query)).toBeUndefined();
});

it.each([
  ["from Order order where order.total > :minimum", ["total"]],
  ["from Order as order where order.total > :minimum", ["total"]],
  ["select order.total from Order order", ["total"]],
  [
    "from Order order where order.total > :minimum order by order.total",
    ["total"],
  ],
  ["from Order order by total", []],
  ["from Order group by total", []],
] as const)("ORDER BY と HQL の別名を区別する %s", (query, attributes) => {
  expect(singleRootHql(query)).toEqual({
    entity: "Order",
    attributes: new Set(attributes),
  });
});

it.each([
  "from CatalogBook as from where from.id > 0",
  "select from.id from CatalogBook as from",
  "from CatalogBook where where where.id > 0",
])("予約語と同じ名前の別名を構文の区切りと区別する %s", (query) => {
  expect(singleRootHql(query)).toEqual({
    entity: "CatalogBook",
    attributes: new Set(["id"]),
  });
});
