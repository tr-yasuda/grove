import assert from "node:assert/strict";
import { test } from "vitest";
import { springMvcEndpoints } from "../src/modules/java/java.ts";

import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jdk = jdkCompilerAvailable();
const imports = `import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
`;

test(
  "Spring MVC の明示されたマッピングを HTTP メソッド、パス、宣言行として読み取る",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@RestController
@RequestMapping(path = {"catalog/", "/inventory"})
class Products {
  @GetMapping({"{id}", "/all/"})
  String get(@PathVariable(required = false) String id) { return id; }

  @RequestMapping(value = "/rest/" + "products", method = {RequestMethod.PUT, RequestMethod.OPTIONS})
  String change() { return "ok"; }
}

@org.springframework.web.bind.annotation.RestController
class Root {
  @org.springframework.web.bind.annotation.PostMapping
  String create() { return "ok"; }
}
`;
    assert.deepEqual(await springMvcEndpoints(source, "Products.java"), {
      kind: "endpoints",
      endpoints: [
        { method: "GET", path: "/catalog/{id}", line: 13 },
        { method: "GET", path: "/catalog/all/", line: 13 },
        { method: "GET", path: "/inventory/{id}", line: 13 },
        { method: "GET", path: "/inventory/all/", line: 13 },
        { method: "PUT", path: "/catalog/rest/products", line: 16 },
        { method: "OPTIONS", path: "/catalog/rest/products", line: 16 },
        { method: "PUT", path: "/inventory/rest/products", line: 16 },
        { method: "OPTIONS", path: "/inventory/rest/products", line: 16 },
        { method: "POST", path: "/", line: 22 },
      ],
    });
  },
);

test(
  "動的なパス、複数のマッピング、絞り込み条件、継承、Spring と確認できない注釈を候補に含めない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
import other.DeleteMapping;

@RestController
@RequestMapping("/catalog")
class Mixed {
  static final String PATH = "/constant";

  @GetMapping(PATH)
  String fromConstant() { return ""; }

  @GetMapping("\${base}/product")
  String fromSetting() { return ""; }

  @GetMapping("/#{configuration.path}")
  String fromExpression() { return ""; }

  @GetMapping({"/safe", "/{id:[0-9]+}"})
  String aliases() { return ""; }

  @GetMapping(value = "/discount", params = "flag=yes")
  String requiredParameter() { return ""; }

  @GetMapping(value = "/discount", headers = "Content-Type=text/plain")
  String requiredHeader() { return ""; }

  @PostMapping(value = "/discount", consumes = "text/plain")
  String consumes() { return ""; }

  @GetMapping(value = "/discount", produces = "text/plain")
  String produces() { return ""; }

  @GetMapping("/old")
  @PostMapping("/new")
  String ambiguous() { return ""; }

  @PostMapping("/create")
  String requestBody(@RequestBody String contents) { return contents; }

  @GetMapping("/../unrelated")
  String traversal() { return ""; }

  @GetMapping("/%2e%2e/unrelated")
  String encodedTraversal() { return ""; }

  @GetMapping("/{id}/{id}")
  String repeatedVariable() { return ""; }

  @GetMapping("/ready")
  @UnknownMapping
  String composed() { return ""; }

  @DeleteMapping("/other")
  String otherMapping() { return ""; }

  @RequestMapping("/any-verb")
  String any() { return ""; }

  @RequestMapping(value = "/trace", method = RequestMethod.TRACE)
  String unsupportedHttpMethod() { return ""; }

  @GetMapping("/ready")
  String ready() { return ""; }
}

@RestController
@RequestMapping(path = "/conditional", headers = "Accept=text/plain")
class Conditional {
  @GetMapping("/ready")
  String ready() { return ""; }
}

@RestController
class Inherited implements Parent {
  @GetMapping("/from-interface")
  String unresolved() { return ""; }
}

@some.framework.RestController
class Other {
  @GetMapping("/from-other-controller")
  String unresolved() { return ""; }
}
`;
    const expectedLine =
      source
        .split("\n")
        .findIndex((line) => line === '  String ready() { return ""; }') + 1;
    assert.deepEqual(await springMvcEndpoints(source, "Mixed.java"), {
      kind: "endpoints",
      endpoints: [
        { method: "GET", path: "/catalog/ready", line: expectedLine },
      ],
    });
    const wildcardOnly = `import org.springframework.web.bind.annotation.*;
@RestController class Unresolved { @GetMapping("/wrong") String get() { return ""; } }`;
    assert.deepEqual(
      await springMvcEndpoints(wildcardOnly, "Unresolved.java"),
      {
        kind: "endpoints",
        endpoints: [],
      },
    );
  },
);

test(
  "不完全な構文を候補として表示せず、512 KiB を超える入力を起動前に拒否する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    assert.deepEqual(
      await springMvcEndpoints(
        imports + '@RestController class C { @GetMapping("/x") String get(',
        "C.java",
      ),
      {
        kind: "syntax",
      },
    );
    assert.deepEqual(await springMvcEndpoints("あ".repeat(180_000), "C.java"), {
      kind: "tooLarge",
    });
  },
);

test(
  "型とメソッドのパスの組み合わせが 256 件を超えたら一覧の生成を中止する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const alternatives = Array.from(
      { length: 17 },
      (_, index) => '"' + index + '"',
    ).join(", ");
    const source =
      imports +
      `
@RestController
@RequestMapping({${alternatives}})
class Many {
  @GetMapping({${alternatives}})
  String get() { return ""; }
}
`;
    assert.deepEqual(await springMvcEndpoints(source, "Many.java"), {
      kind: "tooMany",
    });
  },
);

test(
  "必須のパス変数が欠ける別名と、値を特定できない PathVariable を下書きにしない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@RestController
class Product {
  @GetMapping({"/products/{productId}", "/products"})
  String read(@PathVariable("productId") String id) { return id; }

  @GetMapping("/details/{id}")
  String detail(@PathVariable(PATH_VARIABLE) String id) { return id; }

  @GetMapping(path = {"/latest/{id}", "/latest"})
  String latest(@PathVariable(required = false) String id) { return id; }
}
`;
    assert.deepEqual(await springMvcEndpoints(source, "Product.java"), {
      kind: "endpoints",
      endpoints: [
        { method: "GET", path: "/products/{productId}", line: 12 },
        { method: "GET", path: "/latest/{id}", line: 18 },
        { method: "GET", path: "/latest", line: 18 },
      ],
    });
  },
);

test(
  "プリミティブ、Optional、Map の PathVariable に必要なパスだけを候補にする",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `import java.util.Optional;

@RestController
class Types {
  @GetMapping({"/primitive/{id}", "/primitive"})
  int primitive(@PathVariable(name = "id", required = false) int id) { return id; }

  @GetMapping({"/bool/{enabled}", "/bool"})
  boolean bool(@PathVariable(required = false) boolean enabled) { return enabled; }

  @GetMapping({"/optional/{id}", "/optional"})
  String optional(@PathVariable Optional<String> id) { return id.orElse(""); }

  @GetMapping({"/map/{id}", "/map"})
  String map(@PathVariable java.util.Map<String, String> values) { return values.toString(); }

  @GetMapping("/query")
  int implicit(int count) { return count; }
}
`;
    const endpoints = await springMvcEndpoints(source, "Types.java");
    assert.equal(endpoints.kind, "endpoints");
    assert.deepEqual(
      endpoints.endpoints.map(({ path }) => path),
      [
        "/primitive/{id}",
        "/bool/{enabled}",
        "/bool",
        "/optional/{id}",
        "/optional",
        "/map/{id}",
        "/map",
      ],
    );
  },
);

test(
  "Spring と確定できないクラス注釈と版によって結合が異なる末尾スラッシュを候補にしない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@RestController
@Deprecated
class CouldBeComposed {
  @GetMapping("/ambiguous")
  String ambiguous() { return ""; }
}

@RestController
@RequestMapping("/catalog")
class Catalog {
  @GetMapping({"/catalog/", "/product"})
  String find() { return ""; }
}
`;
    const endpoints = await springMvcEndpoints(source, "Catalog.java");
    assert.equal(endpoints.kind, "endpoints");
    assert.deepEqual(
      endpoints.endpoints.map(({ path }) => path),
      ["/catalog/product"],
    );
  },
);

test(
  "パス末尾の U+FEFF を落として別の URL を提示しない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@RestController
class Product {
  @GetMapping("/actual\uFEFF")
  String find() { return ""; }
}
`;
    assert.deepEqual(await springMvcEndpoints(source, "Product.java"), {
      kind: "endpoints",
      endpoints: [],
    });
  },
);

test(
  "Spring MVC のメソッド注釈は他のメソッドや型の内側にある型名の影響を受けない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      imports +
      `
@RestController
class Products {
  @GetMapping("/generic") <GetMapping> String generic() { return ""; }
  @GetMapping("/ordinary") String ordinary() { class GetMapping {} return ""; }
}
class Helper { <GetMapping> void calculate() {} }
`;
    const result = await springMvcEndpoints(source, "Products.java");
    assert.equal(result.kind, "endpoints");
    assert.deepEqual(
      result.endpoints.map(({ path }) => path),
      ["/generic", "/ordinary"],
    );
  },
);
