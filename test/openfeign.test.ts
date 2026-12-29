import assert from "node:assert/strict";
import { test } from "vitest";
import {
  openFeignEndpoints,
  springMvcEndpoints,
} from "../src/modules/java/java.ts";
import { readOpenFeignResult } from "../src/modules/java/openFeignParser.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jdk = jdkCompilerAvailable();
const imports = `import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestBody;
`;

test(
  "OpenFeign のプレフィックス、HTTP メソッド、名前付きのパス変数とクエリを宣言行とともに読み取る",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@FeignClient(name = "catalog", path = "catalog/", url = "\${catalog.url}")
interface CatalogClient {
  @GetMapping(path = {"/files/{id}/"})
  String find(@PathVariable(name = "id") String id,
    @RequestParam("page-size") long size, @RequestParam(value = "labels") java.lang.Boolean labels,
    @RequestParam("one.two") String dotted, @RequestParam("_x") String underscored);

  @RequestMapping(method = {RequestMethod.HEAD}, value = "/summary")
  void summary();

  @PostMapping
  void refresh();

  @RequestMapping("/default")
  String home();

  @RequestMapping(method = {}, path = "/empty-method")
  String emptyMethod();
}
`;
    assert.deepEqual(await openFeignEndpoints(source, "CatalogClient.java"), {
      kind: "endpoints",
      endpoints: [
        {
          line: 13,
          method: "GET",
          path: "/catalog/files/{id}/",
          parameters: [
            { name: "id", location: "path", type: "string" },
            { name: "page-size", location: "query", type: "integer" },
            { name: "labels", location: "query", type: "boolean" },
            { name: "one.two", location: "query", type: "string" },
            { name: "_x", location: "query", type: "string" },
          ],
        },
        { line: 18, method: "HEAD", path: "/catalog/summary", parameters: [] },
        { line: 21, method: "POST", path: "/catalog", parameters: [] },
        { line: 24, method: "GET", path: "/catalog/default", parameters: [] },
        {
          line: 27,
          method: "GET",
          path: "/catalog/empty-method",
          parameters: [],
        },
      ],
    });
  },
);

test(
  "解決を要するパス、継承、追加の HTTP 条件や不明な引数は OpenFeign の候補に含めない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@FeignClient("clients")
interface CatalogClient {
  @GetMapping("/{id}")
  String noBinding();
  @GetMapping("/{id}")
  String wrongBinding(@PathVariable("other") String id);
  @GetMapping
  String qualifiedPathVariable(@PathVariable("id") java.lang.String id);
  @GetMapping("/{id}")
  String aliasedBinding(@PathVariable("id") String id, @RequestParam("id") String query);
  @GetMapping
  String unnamed(@RequestParam String query);
  @GetMapping
  String trailingDot(@RequestParam("ends.") String query);
  @GetMapping
  String emptyDotSegment(@RequestParam("a..b") String query);
  @GetMapping
  String queryMap(@RequestParam("query") java.util.Map<String, String> query);
  @PostMapping
  String body(@RequestBody String body);
  @GetMapping
  String dynamicOrigin(java.net.URI url);
  @GetMapping({"/one", "/two"})
  String multiPath();
  @RequestMapping(method = {RequestMethod.GET, RequestMethod.POST})
  String multiMethod();
  @GetMapping(path = "/first", value = "/second")
  String dualAliases();
  @GetMapping(path = "/conditional", params = "type=all")
  String conditional();
  @GetMapping
  @PostMapping
  String dualMapping();
  @GetMapping("\${dynamic.path}")
  String dynamic();
  @GetMapping("/../other")
  String normalized();
  @GetMapping("/encoded%2fpath")
  String encoded();
  @GetMapping("/helper")
  default String helper() { return "text"; }
}

@FeignClient("parented")
interface WithParent extends CatalogClient {
  @GetMapping("/inherited")
  String read();
}
@FeignClient(path = "\${remote.prefix}", name = "configured")
interface Configured {
  @GetMapping("/from-config")
  String read();
}
@FeignClient(path = "/{prefix}", name = "templated")
interface PrefixVariable {
  @GetMapping("/nested")
  String read();
}
@FeignClient("class-path")
@RequestMapping("/legacy")
interface ClassLevelMapping {
  @GetMapping("/declared")
  String read();
}

@org.springframework.web.bind.annotation.RestController
class WebController {
  @GetMapping("/controller")
  String read() { return "text"; }
}

@org.springframework.cloud.openfeign.FeignClient("fully-qualified")
interface Supported {
  @org.springframework.web.bind.annotation.GetMapping("/supported")
  String read();
}
`;
    assert.deepEqual(await openFeignEndpoints(source, "CatalogClient.java"), {
      kind: "endpoints",
      endpoints: [
        {
          line:
            source
              .split("\n")
              .findIndex((line) => line.includes('GetMapping("/supported")')) +
            2,
          method: "GET",
          path: "/supported",
          parameters: [],
        },
      ],
    });
    const mvc = await springMvcEndpoints(source, "CatalogClient.java");
    assert.equal(mvc.kind, "endpoints");
    assert.deepEqual(
      mvc.endpoints.map((endpoint) => endpoint.path),
      ["/controller"],
    );
  },
);

test(
  "壊れた Java と本文・候補数の上限を返す",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    assert.deepEqual(
      await openFeignEndpoints("interface Broken {", "Broken.java"),
      { kind: "syntax" },
    );
    assert.deepEqual(
      await openFeignEndpoints("あ".repeat(180_000), "Large.java"),
      { kind: "tooLarge" },
    );
    const methods = Array.from(
      { length: 257 },
      (_, index) => `@GetMapping("/${index}") String endpoint${index}();`,
    ).join("\n");
    assert.deepEqual(
      await openFeignEndpoints(
        `${imports}\n@FeignClient("many") interface Many { ${methods} }`,
        "Many.java",
      ),
      { kind: "tooMany" },
    );
  },
);

test("OpenFeign の解析プロセスが壊れた結果を返す場合は下書きの候補にしない", () => {
  assert.throws(() => readOpenFeignResult("unknown"));
  assert.throws(() =>
    readOpenFeignResult(
      "endpoints\n" + Array.from({ length: 257 }, () => "1\tGET\t/").join("\n"),
    ),
  );
  assert.throws(() =>
    readOpenFeignResult("endpoints\n17\tGET\t/catalog\tquery:filter:unknown"),
  );
});

test(
  "OpenFeign でパス指定のないメソッドと明示したルートを区別する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@FeignClient("catalog")
interface CatalogClient {
  @GetMapping
  String fromBase();
  @GetMapping("")
  String emptyPath();
  @GetMapping("/")
  String root();
}
`;
    assert.deepEqual(await openFeignEndpoints(source, "CatalogClient.java"), {
      kind: "endpoints",
      endpoints: [
        { line: 13, method: "GET", path: "", parameters: [] },
        { line: 15, method: "GET", path: "", parameters: [] },
        { line: 17, method: "GET", path: "/", parameters: [] },
      ],
    });
  },
);

test(
  "Java 標準の Deprecated が付いた OpenFeign 宣言も候補に含める",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@Deprecated
@FeignClient("catalog")
interface CatalogClient {
  @java.lang.Deprecated(since = "2.0")
  @GetMapping("/old")
  String old();

  @example.Deprecated
  @GetMapping("/custom")
  String custom();
}
`;
    assert.deepEqual(await openFeignEndpoints(source, "CatalogClient.java"), {
      kind: "endpoints",
      endpoints: [{ line: 15, method: "GET", path: "/old", parameters: [] }],
    });
  },
);

test(
  "固定のメソッドパスを URL 用に符号化し、Feign の接続先に使えないプレフィックスを除外する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@FeignClient(name = "catalog", path = "/base+path")
interface CatalogClient {
  @GetMapping("/foo|bar")
  String pipe();

  @GetMapping("/和/{id}/keep[]!$&'()+,=:@")
  String files(@PathVariable("id") String id);
}

@FeignClient(name = "invalid", path = "/base|path")
interface InvalidClient {
  @GetMapping("/products")
  String read();
}
`;
    assert.deepEqual(await openFeignEndpoints(source, "CatalogClient.java"), {
      kind: "endpoints",
      endpoints: [
        {
          line: 13,
          method: "GET",
          path: "/base+path/foo%7Cbar",
          parameters: [],
        },
        {
          line: 16,
          method: "GET",
          path: "/base+path/%E5%92%8C/{id}/keep[]!$&'()+,=:@",
          parameters: [{ name: "id", location: "path", type: "string" }],
        },
      ],
    });
  },
);

test(
  "OpenFeign のメソッドごとに引数の型パラメーターを照合する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@FeignClient(name = "records")
interface Records {
  @GetMapping("/records/{id}") String plain(@PathVariable("id") String id);
  @GetMapping("/generic/{id}") <String> String generic(@PathVariable("id") String id);
}
class Helper { <GetMapping> void calculate() {} }
`;
    const result = await openFeignEndpoints(source, "Records.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path, parameters }) => ({ path, parameters })),
      [
        {
          path: "/records/{id}",
          parameters: [{ location: "path", name: "id", type: "string" }],
        },
      ],
    );
  },
);
