import { expect, it } from "vitest";
import { javaJpaDeclarations } from "../src/modules/java/java.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

it.skipIf(!jdkCompilerAvailable())(
  "明示した JPA アノテーションだけを、クラスとメンバーの宣言位置から読む",
  async () => {
    const source = `package store;
import javax.persistence.Entity;
import javax.persistence.Column;
import jakarta.persistence.Table;

// @Entity class Comment {}
@Entity(name = "LegacyName")
@Table(name = "orders")
class Order {
  @Column(name = "order_no") int number;
  @javax.persistence.Column(name = UNKNOWN) int getCode() { return 0; }
  @SomeOtherColumn String copy;
}
class Container {
  @jakarta.persistence.Entity
  static class Draft {
    @jakarta.persistence.Column(name = "draft_no") int number;
  }
}
class Helper {
  @interface Entity {}
  @Entity static class Custom {}
  class NonStatic {
    @jakarta.persistence.Entity static class ValidEntity {}
  }
}
record Address(@Column(name = "street_name") String street) {}
class Base { @interface Column { String name(); } }
class Intermediate extends Base {}
class Account extends Intermediate { @Column(name = "not_jpa") int id; }
class PrivateBase { private @interface Column { String name(); } }
class Card extends PrivateBase { @Column(name = "card_id") int id; }
`;
    expect(await javaJpaDeclarations(source, "Order.java")).toEqual({
      kind: "declarations",
      declarations: [
        {
          kind: "Entity",
          owner: "store.Order",
          member: "",
          name: "LegacyName",
          line: 7,
        },
        {
          kind: "Table",
          owner: "store.Order",
          member: "",
          name: "orders",
          line: 8,
        },
        {
          kind: "Column",
          owner: "store.Order",
          member: "number",
          name: "order_no",
          line: 10,
        },
        {
          kind: "Column",
          owner: "store.Order",
          member: "getCode()",
          name: "",
          line: 11,
        },
        {
          kind: "Entity",
          owner: "store.Container$Draft",
          member: "",
          name: "",
          line: 15,
        },
        {
          kind: "Column",
          owner: "store.Container$Draft",
          member: "number",
          name: "draft_no",
          line: 17,
        },
        {
          kind: "Entity",
          owner: "store.Helper$NonStatic$ValidEntity",
          member: "",
          name: "",
          line: 24,
        },
        {
          kind: "Column",
          owner: "store.Address",
          member: "street",
          name: "street_name",
          line: 27,
        },
        {
          kind: "Column",
          owner: "store.Card",
          member: "id",
          name: "card_id",
          line: 32,
        },
      ],
    });
    const custom = `package store;
import jakarta.persistence.*;
import jakarta.persistence.Column;
import store.LocalBases.ImportedBase;
@interface Entity {}
@Entity class NotAnEntity {}
class LocalBases { static class ImportedBase { @interface Column { String name(); } } }
class Alias extends ImportedBase { @Column(name = "not_jpa") int id; }
`;
    expect(await javaJpaDeclarations(custom, "NotAnEntity.java")).toEqual({
      kind: "declarations",
      declarations: [],
    });
  },
);
