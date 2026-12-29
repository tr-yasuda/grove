import assert from "node:assert/strict";
import { test } from "vitest";
import { jakartaRestEndpoints } from "../src/modules/java/java.ts";
import { readJakartaRestResult } from "../src/modules/java/jakartaRestParser.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const withJdk = { skip: !jdkCompilerAvailable(), timeout: 25_000 };

const imports = `import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
`;

test(
  "相対パスを結合し、空パス・末尾スラッシュ・単純テンプレート・リテラルの URI エンコードを扱う",
  withJdk,
  async () => {
    const source =
      imports +
      `
@Path("/base/")
public class Resource {
  @GET @Path(value = "/日本 語/%61Item/{ id }-item/{serial.no}/") public void nested() {}
  @GET @Path("") public void empty() {}
  @GET @Path("/") public void slash() {}
  @GET public void absent() {}
}
@jakarta.ws.rs.Path("")
class Root {
  @jakarta.ws.rs.PATCH @Path("/one") public void patch() {}
  @jakarta.ws.rs.POST public void post() {}
}
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path, line }) => [method, path, line]),
      [
        [
          "GET",
          "/base/%E6%97%A5%E6%9C%AC%20%E8%AA%9E/%61Item/{id}-item/{serial.no}/",
          6,
        ],
        ["GET", "/base/", 7],
        ["GET", "/base/", 8],
        ["GET", "/base/", 9],
        ["PATCH", "/one", 13],
        ["POST", "/", 14],
      ],
    );
  },
);

test(
  "複雑なテンプレート、変数の重複、別の区間へ正規化されるパス、定数式を候補にしない",
  withJdk,
  async () => {
    const source =
      imports +
      `
@Path("base/{id}")
class Resource {
  @GET @Path("/{id}") public void repeatedAcrossDeclarations() {}
  @GET @Path("/{name}/{name}") public void repeatedWithinMethod() {}
  @GET @Path("/{other:.+}") public void regularExpression() {}
  @GET @Path("/{broken") public void unmatchedBrace() {}
  @GET @Path("/a//b") public void emptySegment() {}
  @GET @Path("/../other") public void dotSegment() {}
  @GET @Path("/.%2e/other") public void encodedDot() {}
  @GET @Path("/a%2Fb") public void encodedSeparator() {}
  @GET @Path("/a%5Cb") public void encodedBackslash() {}
  @GET @Path("/a;b=c") public void matrixParameters() {}
  @GET @Path("other" + "/path") public void concatenation() {}
  @GET @Path(CONSTANT) public void constant() {}
  @GET @Path(path="/missing") public void invalidAttribute() {}
  @GET @Path("/one") @Path("/two") public void duplicateAnnotation() {}
  @GET @Path("/del\\u007F") public void controlCharacter() {}
  @GET @Path("/lone\\ud800") public void loneSurrogate() {}
  @GET @Path("/exact%3Fparam%23fragment") public void ready() {}
}
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path }) => [method, path]),
      [["GET", "/base/{id}/exact%3Fparam%23fragment"]],
    );
  },
);

test(
  "明示された標準動詞の公開メソッドを候補にし、継承やロケーターを推測しない",
  withJdk,
  async () => {
    const source =
      imports +
      `
import jakarta.ws.rs.POST;
import jakarta.ws.rs.HEAD;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.OPTIONS;
import other.PATCH;

@Path("resource")
public class Resource {
  @GET private void privateMethod() {}
  @GET protected void protectedMethod() {}
  @GET void packageMethod() {}
  @GET @POST public void ambiguousMethod() {}
  @GET(invalid = "value") public void invalidVerbArguments() {}
  @GET @CustomVerb public void mixedCustomVerb() {}
  @CustomVerb public void customVerbOnly() {}
  @PATCH public void foreignVerb() {}
  @Path("child") public Child locator() { return new Child(); }
  @Override @GET @Path("local") public String toString() { return ""; }
  @Deprecated @HEAD public void head() {}
  @DELETE public void delete() {}
  @PUT public void put() {}
  @OPTIONS public void options() {}
  @jakarta.ws.rs.PATCH public void explicitPatch() {}
  @GET public native void withoutBody();
}
@Path("/inherited")
class Inherited implements Parent {
  @Override public void inherited() {}
}
interface Parent {
  @GET @Path("inherited")
  void inherited();
}
class Child { @GET public void child() {} }
@Path("abstract")
abstract class Abstract { @GET public void concrete() {} }
@javax.ws.rs.Path("legacy")
class Legacy { @javax.ws.rs.GET public void get() {} }
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ method, path }) => [method, path]),
      [
        ["GET", "/resource/local"],
        ["HEAD", "/resource"],
        ["DELETE", "/resource"],
        ["PUT", "/resource"],
        ["OPTIONS", "/resource"],
        ["PATCH", "/resource"],
      ],
    );

    const wildcardResult = await jakartaRestEndpoints(
      `import jakarta.ws.rs.*;
@Path("/wildcard") class Wildcard { @GET public void get() {} }`,
      "Wildcard.java",
    );
    assert.deepEqual(wildcardResult, { kind: "endpoints", endpoints: [] });
    const shadowedResult = await jakartaRestEndpoints(
      imports +
        `
@Path("/shadowed")
class Resource {
  @interface GET {}
  @GET public void falsePositive() {}
  @jakarta.ws.rs.GET public void realResource() {}
}
`,
      "Resource.java",
    );
    assert.equal(shadowedResult.kind, "endpoints");
    assert.deepEqual(
      shadowedResult.endpoints.map(({ line }) => line),
      [8],
    );
  },
);

test(
  "同じ形のパスと同じ動詞を持つ候補を個別に示し、メディア型の注釈を案内できる",
  withJdk,
  async () => {
    const source =
      imports +
      `
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.Produces;

@Path("/products")
@Produces("text/plain")
class Format {
  @GET @Path("/{id}") public void text() {}
  @GET @Path("/{item}/") @Produces(MediaType.APPLICATION_JSON)
  @Consumes({"application/json"}) public void json() {}
  @jakarta.ws.rs.POST @Path("/{item}") public void post() {}
}
`;
    const result = await jakartaRestEndpoints(source, "Format.java");
    assert.deepEqual(result, {
      kind: "endpoints",
      endpoints: [
        {
          line: 10,
          method: "GET",
          path: "/products/{id}",
          declaration: "Format.text",
          produces: true,
          consumes: false,
          sharedRoute: true,
        },
        {
          line: 12,
          method: "GET",
          path: "/products/{item}/",
          declaration: "Format.json",
          produces: true,
          consumes: true,
          sharedRoute: true,
        },
        {
          line: 13,
          method: "POST",
          path: "/products/{item}",
          declaration: "Format.post",
          produces: true,
          consumes: false,
          sharedRoute: false,
        },
      ],
    });
  },
);

test("壊れた Java 本文や解析上限を報告する", withJdk, async () => {
  assert.deepEqual(
    await jakartaRestEndpoints(
      imports + ' @Path("resource") class Resource { @GET public void',
      "Resource.java",
    ),
    { kind: "syntax" },
  );
  const methods = Array.from(
    { length: 257 },
    (_, index) =>
      `@GET @Path("product-${index}") public void product${index}() {}`,
  ).join("\n");
  assert.deepEqual(
    await jakartaRestEndpoints(
      imports + `@Path("resource") class Resource {\n${methods}\n}`,
      "Resource.java",
    ),
    { kind: "tooMany" },
  );
});

test("Java ファイル名と本文のバイト数を JVM の起動前に検査する", async () => {
  await assert.rejects(
    jakartaRestEndpoints("class Product {}", "../Product.java"),
  );
  assert.deepEqual(
    await jakartaRestEndpoints("あ".repeat(175_000), "Resource.java"),
    { kind: "tooLarge" },
  );
});

test("解析結果は件数、動詞、宣言行、パスのエンコードとメディア注釈の形式を検査する", () => {
  const valid = "1\tGET\tL3g=\t\tR.get\tfalse\tfalse";
  assert.deepEqual(readJakartaRestResult(`endpoints\r\n${valid}\r\n`), {
    kind: "endpoints",
    endpoints: [
      {
        line: 1,
        method: "GET",
        path: "/x",
        declaration: "R.get",
        produces: false,
        consumes: false,
        sharedRoute: false,
      },
    ],
  });
  const malformed = [
    "",
    `endpoints\n${Array.from({ length: 257 }, () => valid).join("\n")}`,
    `endpoints\n${valid.replace("GET", "TRACE")}`,
    `endpoints\n${valid.replace("1", "0")}`,
    `endpoints\n${valid.replace("L3g=", "###")}`,
    `endpoints\n${valid.replace("false", "unknown")}`,
    `endpoints\n${valid}\textra`,
  ];
  for (const output of malformed)
    assert.throws(() => readJakartaRestResult(output));
});

test(
  "同じファイルの名前バインディングとトランザクションは HTTP 動詞として数えない",
  withJdk,
  async () => {
    const source =
      imports +
      `
import jakarta.ws.rs.HttpMethod;
import jakarta.ws.rs.NameBinding;
import jakarta.transaction.Transactional;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@NameBinding
@Retention(RetentionPolicy.RUNTIME)
@interface Logged {}

@NameBinding
@HttpMethod("CONNECT")
@interface InvalidBinding {}

@Path("/products")
class Resource {
  @GET @Logged @Path("logged") public void logged() {}
  @GET @Transactional @Path("transaction") public void transaction() {}
  @GET @InvalidBinding @Path("unsafe") public void unsafe() {}
}
@Path("/shadow")
class Shadow {
  @HttpMethod("CONNECT")
  @interface Logged {}
  @GET @Logged public void unsafe() {}
}
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path }) => path),
      ["/products/logged", "/products/transaction"],
    );
  },
);

test(
  "外部の継承元で単純名が隠れるリソースを候補にしない",
  withJdk,
  async () => {
    const source =
      imports +
      `
@Path("/parent")
class Resource extends ExternalParent {
  @GET public void mightBeParentGet() {}
}
@Path("/interface")
class Implementation implements ExternalInterface {
  @GET public void mightBeInterfaceGet() {}
}
`;
    assert.deepEqual(await jakartaRestEndpoints(source, "Resource.java"), {
      kind: "endpoints",
      endpoints: [],
    });
  },
);

test(
  "同じ区間の変数をサーバーが別々に切り分けるテンプレートは候補にしない",
  withJdk,
  async () => {
    const source =
      imports +
      `
@Path("/products")
class Resource {
  @GET @Path("split/{id}-{serial}") public void split() {}
  @GET @Path("adjacent/{id}{serial}") public void adjacent() {}
  @GET @Path("separate/{id}-suffix/{serial}") public void separate() {}
}
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path }) => path),
      ["/products/separate/{id}-suffix/{serial}"],
    );
  },
);

test(
  "static import が暗黙の java.lang 注釈名と衝突するメソッドを候補にしない",
  withJdk,
  async () => {
    for (const imported of ["Deprecated", "*"]) {
      const source =
        imports +
        `
import static example.Verbs.${imported};

@Path("/products")
class Resource {
  @GET @Deprecated @Path("competing") public void competing() {}
  @GET @java.lang.Deprecated @Path("explicit") public void explicit() {}
}
`;
      const result = await jakartaRestEndpoints(source, "Resource.java");
      assert.equal(result.kind, "endpoints");
      assert.deepEqual(
        result.endpoints.map(({ path }) => path),
        ["/products/explicit"],
      );
    }
  },
);

test(
  "型パラメーターやローカル型の有効範囲を越えて Jakarta REST 注釈を隠さない",
  withJdk,
  async () => {
    const source =
      imports +
      `
@Path("/visible")
class Resource {
  @GET @Path("/generic") public <GET> void generic() {}
  @GET @Path("/ordinary") public void ordinary() { class GET {} }
}
class Helper { public <GET> void calculate() {} @interface Path {} }
@Path("/shadowed")
class Shadow<GET> { @GET public void unresolved() {} }
`;
    const result = await jakartaRestEndpoints(source, "Resource.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path }) => path),
      ["/visible/generic", "/visible/ordinary"],
    );
  },
);
