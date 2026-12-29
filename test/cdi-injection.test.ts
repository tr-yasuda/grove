import { describe, expect, it } from "vitest";
import { scanCdiSources } from "../src/modules/java/cdi/parse.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const declarations = `
package sample;
import jakarta.inject.*;
import jakarta.enterprise.context.*;
import jakarta.enterprise.inject.*;
import java.lang.annotation.*;
import static java.lang.annotation.RetentionPolicy.RUNTIME;

interface Catalog {}
interface Other {}
class Names { static final String NORTH = "nor" + "th"; }
abstract class Base implements Catalog {}
@Qualifier @Retention(RUNTIME) @interface Regional {}
@Qualifier @Retention(RUNTIME) @interface Express {}
@Qualifier @Retention(RUNTIME) @interface Valued { String value(); }
@Qualifier @Repeatable(Regions.class) @Retention(RUNTIME) @interface Region { String value(); }
@Retention(RUNTIME) @interface Regions { Region[] value(); }
@ApplicationScoped class Basic extends Base {}
@Dependent @Named("north") class NamedCatalog implements Catalog {}
@Named @Dependent class Shop implements Catalog {}
@Model class Modeled implements Catalog {}
@Dependent @Regional class RegionalCatalog implements Catalog {}
@Dependent @Regional @Express class ExpressCatalog implements Catalog {}
@Dependent @Valued("a") class ValuedCatalog implements Catalog {}
@Alternative @Dependent class AlternateCatalog implements Catalog {}
@Vetoed @Dependent class VetoedCatalog implements Catalog {}
@Dependent @Typed(Other.class) class Restricted implements Catalog, Other {}
@Dependent class Factory {
  @Produces Catalog defaultCatalog() { return null; }
  @Produces @Regional Catalog regionalCatalog = null;
  @Produces @Regional @Express Catalog fastCatalog() { return null; }
  @Produces @Named(Names.NORTH) Catalog namedCatalog() { return null; }
  @Produces @Named("<error>") Long realName() { return 1L; }
  @Produces @Named(external.Names.SOUTH) Long unknownName() { return 1L; }
}
class LegacyFactory { @Produces Catalog legacy() { return null; } }
@Dependent abstract class ScopedParent {}
class ScopedFactory extends ScopedParent { @Produces Catalog inherited() { return null; } }
@Regional @Dependent class RegionalFactory { @Produces Catalog stillDefault() { return null; } }
class Plain implements Catalog {}
@org.springframework.stereotype.Service class OnlySpring implements Catalog {}
@ApplicationScoped class UnknownParentCatalog extends external.QualifiedBase implements Catalog {}
@Dependent @Region("east") @Region("west") class RepeatedCatalog implements Catalog {}
class Outer {
  @Dependent static class Nested implements Catalog {}
  @Dependent class Inner implements Catalog {}
}
`;
const consumer = `
package sample;
import jakarta.inject.*;
import jakarta.enterprise.inject.*;
class Order {
  @Inject Catalog basic;
  @Inject @Any Other anyOther;
  @Inject @Named Catalog shop;
  @Inject @Named("modeled") Catalog stereotypeNamed;
  @Inject @Valued("a") Catalog valued;
  @Inject @Region("east") @Region("west") Catalog repeated;
  @Inject java.util.List<Catalog> generic;
  @Inject Missing external;
  @Inject @Named("<error>") Long literalName;
  @Inject @Named(external.Names.NORTH) Long missingName;
  @Inject Order(@Regional @Express Catalog fast, @Named(Names.NORTH) Catalog north) {}
  @Inject void configure(@Default Catalog configured) {}
  @Inject <T> void genericInitializer(Catalog genericInitializerTarget) {}
  void plain(Catalog ignored) {}
}
`;
const files = [
  { fileName: "Order.java", content: consumer },
  { fileName: "Beans.java", content: declarations },
  {
    fileName: "Another.java",
    content:
      "package another; interface Catalog {} @jakarta.enterprise.context.Dependent class Another implements Catalog {}",
  },
  {
    fileName: "ForeignInjection.java",
    content:
      "package another; @interface Inject {} class ForeignInjection { @Inject Catalog misleading; }",
  },
  {
    fileName: "Hidden.java",
    content:
      "package hidden; @jakarta.enterprise.context.Dependent class Hidden implements java.lang.Runnable { public void run() {} }",
  },
  {
    fileName: "package-info.java",
    content: "@jakarta.enterprise.inject.Vetoed package hidden;",
  },
  {
    fileName: "Runner.java",
    content: "class Runner { @jakarta.inject.Inject Runnable runner; }",
  },
];

async function scan(name: string, sourceIndex = 0) {
  const { content } = files[sourceIndex];
  const offset = content.indexOf(name);
  expect(offset).toBeGreaterThan(-1);
  return scanCdiSources(
    files,
    sourceIndex,
    offset,
    new AbortController().signal,
  );
}

function observed(result: Awaited<ReturnType<typeof scan>>) {
  expect(result.kind).toBe("matches");
  if (result.kind !== "matches") throw Error("候補を取得できませんでした。");
  return result.candidates.map(({ name, reason }) => [name, reason]).sort();
}

describe.skipIf(!jdkCompilerAvailable())(
  "CDI の注入先を Java ソースから絞る",
  () => {
    it("継承と既定 qualifier を照合し、producer 自身の qualifier と発見条件を使う", async () => {
      expect(observed(await scan("Catalog basic"))).toEqual([
        ["sample.AlternateCatalog", "activation"],
        ["sample.Basic", "standard"],
        ["sample.Factory#defaultCatalog", "standard"],
        ["sample.Factory#namedCatalog", "standard"],
        ["sample.LegacyFactory#legacy", "discovery"],
        ["sample.Modeled", "standard"],
        ["sample.NamedCatalog", "standard"],
        ["sample.OnlySpring", "discovery"],
        ["sample.Outer.Nested", "standard"],
        ["sample.Plain", "discovery"],
        ["sample.RegionalFactory#stillDefault", "standard"],
        ["sample.ScopedFactory#inherited", "standard"],
        ["sample.Shop", "standard"],
      ]);
    });

    it("constructor 引数の二つの marker qualifier を同時に照合する", async () => {
      expect(observed(await scan("Catalog fast"))).toEqual([
        ["sample.ExpressCatalog", "standard"],
        ["sample.Factory#fastCatalog", "standard"],
      ]);
    });

    it("@Named の文字列で同じ型を区別し、@Named のみでも既定候補に含める", async () => {
      expect(observed(await scan("Catalog north"))).toEqual([
        ["sample.Factory#namedCatalog", "standard"],
        ["sample.NamedCatalog", "standard"],
      ]);
    });

    it("Named のローカル定数を照合し、解決できない定数を文字列として扱わない", async () => {
      const result = await scan("Long literalName");
      expect(observed(result)).toEqual([
        ["sample.Factory#realName", "standard"],
      ]);
      expect(result).toMatchObject({
        partial: ["unresolved"],
        qualifiers: [{ type: "jakarta.inject.Named", value: "<error>" }],
      });
      expect(await scan("Long missingName")).toEqual({ kind: "unresolved" });
    });

    it("@Named の値を省略した注入フィールドにはそのフィールド名を使う", async () => {
      expect(observed(await scan("Catalog shop"))).toEqual([
        ["sample.Shop", "standard"],
      ]);
    });

    it("stereotype の既定 Bean 名を明示の Named qualifier として扱わない", async () => {
      expect(observed(await scan("Catalog stereotypeNamed"))).toEqual([]);
    });

    it("@Any の引数でも @Typed の公開型だけを使う", async () => {
      expect(observed(await scan("Other anyOther"))).toEqual([
        ["sample.Restricted", "standard"],
      ]);
    });

    it("initializer 引数と明示的な @Default からも注入先を探せる", async () => {
      expect(observed(await scan("Catalog configured"))).toContainEqual([
        "sample.Basic",
        "standard",
      ]);
    });

    it("値付き独自 qualifier やパラメーター化された型には単純一致を使わない", async () => {
      expect(await scan("Catalog valued")).toEqual({ kind: "unsupported" });
      expect(await scan("java.util.List<Catalog> generic")).toEqual({
        kind: "unsupported",
      });
    });

    it("繰り返し qualifier を既定 qualifier に置き換えない", async () => {
      expect(await scan("Catalog repeated")).toEqual({ kind: "unsupported" });
      const result = await scan("Catalog basic");
      expect(observed(result).map(([name]) => name)).not.toContain(
        "sample.RepeatedCatalog",
      );
      expect(result).toMatchObject({ partial: ["unresolved", "unsupported"] });
    });

    it("別パッケージの独自 Inject や通常の引数は注入点として認識しない", async () => {
      expect(await scan("Catalog misleading", 3)).toEqual({
        kind: "no-injection",
      });
      expect(await scan("Catalog ignored")).toEqual({ kind: "no-injection" });
    });

    it("型変数を宣言する initializer を注入点として扱わない", async () => {
      expect(await scan("Catalog genericInitializerTarget")).toEqual({
        kind: "no-injection",
      });
    });

    it("解決できない型と、Vetoed パッケージを除外した結果の空集合を区別する", async () => {
      expect(await scan("Missing external")).toEqual({ kind: "unresolved" });
      expect(observed(await scan("Runnable runner", 6))).toEqual([]);
    });
  },
);
