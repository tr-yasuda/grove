import assert from "node:assert/strict";
import { test } from "vitest";
import { micronautHttpEndpoints } from "../src/modules/java/java.ts";
import { readMicronautHttpResult } from "../src/modules/java/micronautHttpParser.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const withJdk = { skip: !jdkCompilerAvailable(), timeout: 25_000 };

test(
  "Micronaut の直接宣言でパスの省略・別名・単一の uris と明示された動詞を扱う",
  withJdk,
  async () => {
    const source = `import io.micronaut.http.MediaType;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.http.annotation.Post;
import io.micronaut.http.annotation.Put;
import io.micronaut.http.annotation.Patch;
import io.micronaut.http.annotation.Delete;
import io.micronaut.http.annotation.Head;
import io.micronaut.http.annotation.Options;
import io.micronaut.http.annotation.PathVariable;

@Controller(value = "Products/")
class Products {
  @Get(produces = MediaType.TEXT_PLAIN) String index() { return ""; }
  @Post("/") public String create() { return ""; }
  @Put(uri = "/edit/{id}") String edit(@PathVariable("id") String other) { return other; }
  @Patch(value = "Partial/") String partial() { return ""; }
  @Delete(uris = {"/remove"}) String remove() { return ""; }
  @Head("/status") String status() { return ""; }
  @Options(uris = "/options", consumes = MediaType.TEXT_PLAIN) String options() { return ""; }
}

@io.micronaut.http.annotation.Controller
class Root {
  @io.micronaut.http.annotation.Get(uri = "/standalone", headRoute = false)
  String standalone() { return ""; }
  @io.micronaut.http.annotation.Get("/")
  String landing() { return ""; }
}
`;
    assert.deepEqual(await micronautHttpEndpoints(source, "Products.java"), {
      kind: "endpoints",
      endpoints: [
        { line: 14, method: "GET", path: "/Products" },
        { line: 15, method: "POST", path: "/Products" },
        { line: 16, method: "PUT", path: "/Products/edit/{id}" },
        { line: 17, method: "PATCH", path: "/Products/Partial" },
        { line: 18, method: "DELETE", path: "/Products/remove" },
        { line: 19, method: "HEAD", path: "/Products/status" },
        { line: 20, method: "OPTIONS", path: "/Products/options" },
        { line: 26, method: "GET", path: "/standalone" },
        { line: 28, method: "GET", path: "/" },
      ],
    });
  },
);

test(
  "ルートを一つに確定できない注釈や同名の別型から候補を作らない",
  withJdk,
  async () => {
    const source = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.http.annotation.Post;
import io.micronaut.http.annotation.UriMapping;
import io.micronaut.http.client.annotation.Client;

@Controller("/api")
class Api {
  @Get("/one") @Post("/two") String ambiguousVerb() { return ""; }
  @Get("/first") @Get("/second") String repeatedVerb() { return ""; }
  @Get(value="/one", uri="/two") String conflictingAliases() { return ""; }
  @Get(value="/one", uris={"/two"}) String addedAlias() { return ""; }
  @Get(uris={"/one", "/two"}) String multiple() { return ""; }
  @Get(uris={}) String emptyUris() { return ""; }
  @Get("/one") @UriMapping("/two") String mixedUri() { return ""; }
  @Get("") String implicitMethodName() { return ""; }
  @Get("/private") private String privateMethod() { return ""; }
  @Get("/static") static String staticMethod() { return ""; }
  @Get("/native") native String noBody();
  @CustomMapping @Get("/mixed") String mixedCustom() { return ""; }
  @CustomMapping String custom() { return ""; }
  @Get(UNKNOWN) String constant() { return ""; }
  @Get("/" + "joined") String concatenation() { return ""; }
  @Get(nonexistent="/") String unknownAttribute() { return ""; }
  @Post(headRoute=false) String invalidAttribute() { return ""; }
  @Deprecated @Get("/supported") String ready() { return ""; }
  @Get("/repeat/{id}") String choiceOne(String id) { return ""; }
  @Get("/repeat/{name}") String choiceTwo(String name) { return ""; }
  @Post("/repeat/{id}") String otherVerb(String id) { return ""; }
}

@Controller("/one") @Controller("/two")
class RepeatedController { @Get String repeated() { return ""; } }
@Controller("/api") @UriMapping("/alt")
class MixedController { @Get String mixed() { return ""; } }
@Controller(value = "/port", port = "8081")
class WithPort { @Get String shiftedPort() { return ""; } }
@Controller("")
class EmptyController { @Get String named() { return ""; } }
@Controller(uri = "/wrong-member")
class WrongControllerMember { @Get String wrong() { return ""; } }
@Controller("/one") @Client("/two")
class ConflictingRole { @Get String ambiguousRole() { return ""; } }
@Client("/external")
interface Remote { @Get String fetch(); }
@Controller("/base")
class Inherited extends Base {
  @Get String definedHere() { return ""; }
}
class Base {}
@Controller("/abstract")
abstract class Abstract { @Get String concrete() { return ""; } }
@Controller("/shadow")
class ShadowMethod {
  @interface Get { String value(); }
  @Get("/other") String shadowed() { return ""; }
  @io.micronaut.http.annotation.Get("/exact") String qualified() { return ""; }
}
@foreign.Controller("/wrong")
class ForeignController { @Get String foreign() { return ""; } }
@interface CustomMapping {}
`;
    const result = await micronautHttpEndpoints(source, "Api.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path }) => [method, path]),
      [
        ["GET", "/api/supported"],
        ["POST", "/api/repeat/{id}"],
        ["GET", "/shadow/exact"],
      ],
    );
  },
);

test(
  "独立した必須変数を持つルートを表示し、展開や正規化で意味が変わるパスを候補にしない",
  withJdk,
  async () => {
    const source = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;

@Controller("/stores/{store}")
class Store {
  @Get("/items/{id}") String item(String store, String id) { return id; }
  @Get("/repeat/{store}") String duplicateAcrossDeclarations() { return ""; }
  @Get("/repeat/{id}/{id}") String duplicateWithinMethod() { return ""; }
  @Get("/optional{/id}") String optional() { return ""; }
  @Get("/items/{?id}") String queryExpansion() { return ""; }
  @Get("/{+value}") String reservedExpansion() { return ""; }
  @Get("/{id:3}") String modifier() { return ""; }
  @Get("/{id*}") String explode() { return ""; }
  @Get("/{id,other}") String severalVariables() { return ""; }
  @Get("/item-{id}") String partialSegment() { return ""; }
  @Get("/items/{id") String openBrace() { return ""; }
  @Get("/items/id}") String closeBrace() { return ""; }
  @Get("/items//latest") String emptySegment() { return ""; }
  @Get("//another") String multipleLeadingSlashes() { return ""; }
  @Get("/another//") String multipleTrailingSlashes() { return ""; }
  @Get("/items/../latest") String parentSegment() { return ""; }
  @Get("/items/./latest") String sameSegment() { return ""; }
  @Get("/items/%2e%2e/latest") String encodedParentSegment() { return ""; }
  @Get("/items/café") String rawUnicode() { return ""; }
  @Get("/items/caf%C3%A9") String escapedUnicode() { return ""; }
  @Get("/items/value;key=x") String punctuation() { return ""; }
  @Get("/items/%gh") String malformedEscape() { return ""; }
  @Get("/items?sort=asc") String query() { return ""; }
  @Get("/items#latest") String fragment() { return ""; }
  @Get("/items\\nlatest") String lineBreak() { return ""; }
  @Get("/items\\\\latest") String backslash() { return ""; }
  @Get("/items\\uD800") String invalidUnicode() { return ""; }
  @Get("/items/\${controller.path}") String property() { return ""; }
}
@Controller("http://example.test")
class Absolute {
  @Get String remote() { return ""; }
}
@Controller("/\${config.path}")
class Configured {
  @Get String unknown() { return ""; }
}
`;
    const result = await micronautHttpEndpoints(source, "Store.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path }) => path),
      [
        "/stores/{store}/items/{id}",
        "/stores/{store}/items/caf%C3%A9",
        "/stores/{store}/items/value;key=x",
      ],
    );
  },
);

test("解析を開始する前に Java の入力が 512 KiB を超えると知らせる", async () => {
  assert.deepEqual(
    await micronautHttpEndpoints("あ".repeat(180_000), "Api.java"),
    { kind: "tooLarge" },
  );
});

test(
  "構文エラーと候補件数の上限を表示し、繰り返すパスで解析の出力上限を超えない",
  withJdk,
  async () => {
    const imports = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
`;
    const methods = Array.from(
      { length: 256 },
      (_, index) =>
        `@Get("/item${index}") String item${index}() { return ""; }`,
    ).join("\n");
    assert.deepEqual(
      await micronautHttpEndpoints(imports + "class Broken {", "Api.java"),
      { kind: "syntax" },
    );
    assert.deepEqual(
      await micronautHttpEndpoints(
        imports +
          `@Controller("/api") class Api {
${methods}
@Get("/extra") String extra() { return ""; }
}`,
        "Api.java",
      ),
      { kind: "tooMany" },
    );
    const alternatives = Array.from(
      { length: 255 },
      (_, index) => `"/item${index}"`,
    ).join(", ");
    assert.deepEqual(
      await micronautHttpEndpoints(
        imports +
          `@Controller("/api") class Api {
  @Get(uris = {${alternatives}}) String alternatives() { return ""; }
  @Get(uris = {"/extra-a", "/extra-b"}) String extras() { return ""; }
}`,
        "Api.java",
      ),
      { kind: "tooMany" },
    );
    const result = await micronautHttpEndpoints(
      imports + `@Controller("/api") class Api { ${methods} }`,
      "Api.java",
    );
    assert.equal(result.kind, "endpoints");
    assert.equal(result.endpoints.length, 256);
    assert.equal(result.endpoints.at(-1)?.path, "/api/item255");
    assert.deepEqual(
      await micronautHttpEndpoints(
        imports +
          `@Controller("/${"a".repeat(60_000)}") class Api { ${methods} }`,
        "Api.java",
      ),
      { kind: "endpoints", endpoints: [] },
    );
  },
);

test("解析プロセスの不明な出力と件数上限を超えた応答を候補として扱わない", () => {
  assert.throws(
    () => readMicronautHttpResult("unexpected"),
    /解析結果を読み取れません/,
  );
  assert.throws(
    () =>
      readMicronautHttpResult(
        "endpoints\n" + "1\tGET\tLw==\tLw==\ttrue\ttrue\n".repeat(257),
      ),
    /解析結果を読み取れません/,
  );
  assert.throws(() =>
    readMicronautHttpResult("endpoints\n1\tGET\t!\tLw==\ttrue\ttrue\n"),
  );
  const oversizedPath = Buffer.from("/" + "a".repeat(2048)).toString("base64");
  assert.throws(() =>
    readMicronautHttpResult(
      `endpoints\n1\tGET\t${oversizedPath}\tLw==\ttrue\ttrue\n`,
    ),
  );
  const suffixes = Array.from({ length: 256 }, () => "Lw==").join(",");
  assert.throws(
    () =>
      readMicronautHttpResult(
        `endpoints\n1\tGET\tLw==\t${suffixes}\tfalse\ttrue\n2\tGET\tLw==\tLw==\ttrue\ttrue\n`,
      ),
    /解析結果を読み取れません/,
  );
});

test(
  "複数 URI の宣言と暗黙の HEAD が同じルートを登録すると、競合する下書きを表示しない",
  withJdk,
  async () => {
    const source = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.http.annotation.Head;

@Controller("/products")
class Products {
  @Get("/x") String direct() { return ""; }
  @Get(uris = {"/x", "/y"}) String multiple() { return ""; }
  @Get("/both") String getBoth() { return ""; }
  @Head("/both") String headBoth() { return ""; }
  @Get(value = "/exact", headRoute = false) String getExact() { return ""; }
  @Head("/exact") String headExact() { return ""; }
  @Head("/flipped") String headFlipped() { return ""; }
  @Get("/flipped") String getFlipped() { return ""; }
  @Get(uris = {"/reverse", "/related"}) String multiFirst() { return ""; }
  @Get("/reverse") String directLast() { return ""; }
}
`;
    const result = await micronautHttpEndpoints(source, "Products.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path }) => [method, path]),
      [
        ["GET", "/products/both"],
        ["GET", "/products/exact"],
        ["HEAD", "/products/exact"],
        ["GET", "/products/flipped"],
      ],
    );
  },
);

test(
  "固定や別の変数付きルートに重なる動的候補を照合し、別名と uris の併用も重複に数える",
  withJdk,
  async () => {
    const source = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Delete;
import io.micronaut.http.annotation.Get;
import io.micronaut.http.annotation.Head;

@Controller("/users")
class Users {
  @Delete("/{id}") String removeOne(String id) { return ""; }
  @Delete("/all") String removeAll() { return ""; }
  @Get("/example") String getExample() { return ""; }
}
@Controller("/orders")
class Orders {
  @Get("/{id}/view") String show(String id) { return ""; }
  @Get("/latest/{action}") String latest(String action) { return ""; }
  @Get("/recent") String recent() { return ""; }
}
@Controller("/aliases")
class Aliases {
  @Get(value="/legacy", uris={"/current"}) String first() { return ""; }
  @Get(uri="/older", uris="/newer") String second() { return ""; }
  @Get(value="/fixed", uri="/alternate") String ambiguousAlias() { return ""; }
  @Head("/legacy") String legacyHead() { return ""; }
  @Head("/current") String currentHead() { return ""; }
  @Head("/older") String olderHead() { return ""; }
  @Get("/newer") String newerGet() { return ""; }
  @Head("/fixed") String fixedHead() { return ""; }
  @Get("/alternate") String alternateGet() { return ""; }
  @Head("/available") String available() { return ""; }
}
`;
    const result = await micronautHttpEndpoints(source, "Users.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path, overlappingPathIndexes }) => [
        method,
        path,
        overlappingPathIndexes?.map(
          (index) => result.overlapPathTable?.[index],
        ) ?? [],
      ]),
      [
        ["DELETE", "/users/{id}", ["/users/all"]],
        ["DELETE", "/users/all", []],
        ["GET", "/users/example", []],
        ["GET", "/orders/{id}/view", ["/orders/latest/{action}"]],
        ["GET", "/orders/latest/{action}", ["/orders/{id}/view"]],
        ["GET", "/orders/recent", []],
        ["HEAD", "/aliases/available", []],
      ],
    );
  },
);

test(
  "256件すべてのルートが交差しても、長い接頭辞を含む IPC 応答のサイズを抑える",
  withJdk,
  async () => {
    const segmentsCount = 8;
    const controllerPrefix = "/" + "a".repeat(1998);
    const methods = Array.from({ length: 256 }, (_, mask) => {
      const parameters: string[] = [];
      const segments = Array.from({ length: segmentsCount }, (_, index) => {
        if ((mask & (1 << index)) === 0) return "a";
        parameters.push(`String p${index}`);
        return `{p${index}}`;
      });
      return `  @Get("/${segments.join("/")}") String route${mask}(${parameters.join(", ")}) { return ""; }`;
    });
    const source = `import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
@Controller("${controllerPrefix}")
class Routes {
${methods.join("\n")}
}
`;
    assert(Buffer.byteLength(source) < 512 * 1024);
    const result = await micronautHttpEndpoints(source, "Routes.java");
    assert.equal(result.kind, "endpoints");
    assert.equal(result.endpoints.length, 256);
    const responseBytes = Buffer.byteLength(JSON.stringify(result));
    assert(
      responseBytes < 2 * 1024 * 1024,
      `256件の候補が交差したときの解析応答が ${responseBytes} バイトに増えました。`,
    );
    const table = result.overlapPathTable;
    assert(table);
    assert.equal(table.length, 256);
    const [fixed, ...dynamic] = result.endpoints;
    assert.equal(fixed.overlappingPathIndexes, undefined);
    for (const route of dynamic) {
      const indexes = route.overlappingPathIndexes;
      assert(indexes);
      assert.deepEqual(
        indexes.map((index) => table[index]),
        table.filter((path) => path !== route.path),
      );
    }
  },
);
