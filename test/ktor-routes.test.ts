import { expect, test } from "vitest";
import { inspectKtorRoutes } from "../src/modules/kotlin/ktorRoutesProcess.ts";

const realCompiler = process.env.GROVE_TEST_KOTLINC === "1";

test.skipIf(!realCompiler)(
  "Ktor の入れ子と別名を解釈し、ルートを既存 HTTP クライアントの動詞と本文オフセットで返す",
  async () => {
    const source = [
      "\uFEFFpackage sample",
      "import io.ktor.server.application.Application as KtorApp",
      "import io.ktor.server.routing.*",
      "import io.ktor.server.routing.routing as routes",
      "import io.ktor.server.routing.get as fetch",
      "import io.ktor.server.response.*",
      'val hint = "🌱 routing { get() }"',
      "fun KtorApp.module() {",
      "  routes {",
      '    route("/catalog") {',
      "      fetch {}",
      '      fetch("/") {}',
      '      fetch(path = "{id}") {}',
      '      head("status") {}',
      '      post("/new") {}',
      '      put("{id}") {}',
      '      patch(path = "{id}") {}',
      '      delete("{id}") {}',
      '      options("/allowed") {}',
      '      route("/日本語/") {',
      "        fetch() {}",
      '        fetch("leaf") {}',
      "      }",
      "    }",
      '    fetch("/") {}',
      "  }",
      "}",
    ].join("\r\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "routes",
      routes: [
        ["fetch {}", "GET", "/catalog"],
        ['fetch("/") {}', "GET", "/catalog/"],
        ['fetch(path = "{id}") {}', "GET", "/catalog/{id}"],
        ['head("status")', "HEAD", "/catalog/status"],
        ['post("/new")', "POST", "/catalog/new"],
        ['put("{id}")', "PUT", "/catalog/{id}"],
        ['patch(path = "{id}")', "PATCH", "/catalog/{id}"],
        ['delete("{id}")', "DELETE", "/catalog/{id}"],
        ['options("/allowed")', "OPTIONS", "/catalog/allowed"],
        ["fetch() {}", "GET", "/catalog/日本語/"],
        ['fetch("leaf")', "GET", "/catalog/日本語/leaf"],
        ['fetch("/") {}', "GET", "/"],
      ].map(([snippet, method, path]) => ({
        offset:
          path === "/"
            ? source.lastIndexOf(snippet!)
            : source.indexOf(snippet!),
        method,
        path,
      })),
    });
  },
);

test.skipIf(!realCompiler)(
  "同名宣言、未知レシーバー、動的・条件付きセレクターを Ktor の静的候補にしない",
  async () => {
    const source = [
      "import io.ktor.server.application.Application",
      "import io.ktor.server.routing.*",
      "import io.ktor.server.routing.get as ktorGet",
      "import io.ktor.server.routing.routing",
      "import io.ktor.server.routing.route",
      "import local.other.*",
      "import local.Other.get as localGet",
      'val sample = "routing { ktorGet(123) {} }"',
      "private fun put(path: String, run: () -> Unit) {}",
      "fun Other.module() {",
      '  routing { ktorGet("/other") {} }',
      "}",
      "fun Application.shadowArgument(ktorGet: (String, () -> Unit) -> Unit) {",
      '  routing { ktorGet("/argument") {} }',
      "}",
      "fun <Application> Application.shadowType() {",
      '  routing { ktorGet("/shadowed-type") {} }',
      "}",
      "fun Application.module() {",
      '  if (enabled) routing { ktorGet("/conditional-root") {} }',
      "  routing {",
      '    other.ktorGet("/receiver") {}',
      '    localGet("/import") {}',
      '    put("/declared") {}',
      '    get("/wildcard-shadow") {}',
      '    authenticate { ktorGet("/condition") {} }',
      '    if (enabled) ktorGet("/conditional") {}',
      '    route(prefix) { ktorGet("/dynamic") {} }',
      '    route("/{id}") { ktorGet("/{id}") {} }',
      '    route("/a/..") { ktorGet("/dot-segment") {} }',
      '    route("/split") {',
      "      val (ktorGet, unused) = callbacks()",
      '      ktorGet("/shadowed-destructuring") {}',
      "    }",
      '    ktorGet("/files/{extension?}") {}',
      '    ktorGet("/files/{rest...}") {}',
      '    ktorGet("/files/*") {}',
      '    ktorGet("/files/%2e") {}',
      '    ktorGet("$prefix") {}',
      '    ktorGet(Regex("/regular")) {}',
      '    ktorGet("/literal-1") {}',
      '    ktorGet("""/literal-2""") {}',
      '    ktorGet("/caf\\u00E9") {}',
      "  }",
      "}",
    ].join("\n");
    const outcome = await inspectKtorRoutes(
      source,
      AbortSignal.timeout(10_000),
    );
    expect(outcome).toEqual({
      kind: "routes",
      routes: [
        {
          offset: source.indexOf('ktorGet("/literal-1")'),
          method: "GET",
          path: "/literal-1",
        },
        {
          offset: source.indexOf('ktorGet("""/literal-2""")'),
          method: "GET",
          path: "/literal-2",
        },
        {
          offset: source.indexOf('ktorGet("/caf'),
          method: "GET",
          path: "/café",
        },
      ],
    });
  },
);

test.skipIf(!realCompiler)(
  "固定・可変のパスを同じ HTTP メソッド内で比較し、競合する宣言を指す",
  async () => {
    const declarations = [
      'get("/items/{id}") {}',
      'get("/items/caf%C3%A9") {}',
      'get("/items/café/") {}',
      'get("/items/café") {}',
      'get("/{group}/café") {}',
      'post("/items/café") {}',
      'get("/items/{other}") {}',
      'get("/items") {}',
      'get("/items/") {}',
      'get("/items/%2e%2e/normalized") {}',
      'get("/items/not%2Fa%2Fsegment") {}',
      'get("/items/%ZZ") {}',
      'get("/items/%80") {}',
      'get("/items/%66oo?ignored") {}',
      'get("/items/%66oo#ignored") {}',
    ];
    const source = [
      "import io.ktor.server.application.*",
      "import io.ktor.server.routing.*",
      "fun Application.module() { routing {",
      ...declarations,
      "} }",
    ].join("\n");
    const outcome = await inspectKtorRoutes(
      source,
      AbortSignal.timeout(10_000),
    );
    expect(outcome).toEqual({
      kind: "routes",
      routes: [
        {
          method: "GET",
          path: "/items/{id}",
          overlappingRouteIndexes: [1, 3, 4, 6, 9, 10],
        },
        { method: "GET", path: "/items/café", overlappingRouteIndexes: [3] },
        { method: "GET", path: "/items/café/" },
        { method: "GET", path: "/items/café", overlappingRouteIndexes: [1] },
        {
          method: "GET",
          path: "/{group}/café",
          overlappingRouteIndexes: [0, 1, 3, 6],
        },
        { method: "POST", path: "/items/café" },
        {
          method: "GET",
          path: "/items/{other}",
          overlappingRouteIndexes: [0, 1, 3, 4, 9, 10],
        },
        { method: "GET", path: "/items" },
        { method: "GET", path: "/items/" },
        { method: "GET", path: "/items/foo%3Fignored" },
        { method: "GET", path: "/items/foo%23ignored" },
      ].map((route, index) => ({
        ...route,
        offset: source.indexOf(declarations[index < 9 ? index : index + 4]!),
      })),
    });
  },
);

test.skipIf(!realCompiler).each([
  {
    declarations: Array.from(
      { length: 257 },
      (_, index) => `get("/route-${index}") {}`,
    ),
    kind: "tooManyRoutes",
  },
  {
    declarations: [`get("/${"a".repeat(4096)}") {}`],
    kind: "pathLimit",
  },
  {
    declarations: ['get("/incomplete") {'],
    kind: "sourceSyntax",
  },
])(
  "候補が部分結果になる場合は $kind を返す",
  async ({ declarations, kind }) => {
    const source = [
      "import io.ktor.server.application.Application",
      "import io.ktor.server.routing.*",
      "fun Application.module() { routing {",
      ...declarations,
      "} }",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({ kind });
  },
);

test.skipIf(!realCompiler)(
  "Application の式本体と HTTP メソッド付き route のルートを区別する",
  async () => {
    const source = [
      "import io.ktor.server.application.Application",
      "import io.ktor.server.routing.*",
      "import io.ktor.http.HttpMethod as Verb",
      "fun Application.module() = routing {",
      "  get {}",
      '  get("/") {}',
      '  route("/jobs", Verb.Post) { handle { } }',
      '  route(path = "/jobs", method = Verb.Delete) { handle { } }',
      '  route("/missing-handler", Verb.Get) { }',
      '  route("/conditional", Verb.Get) { if (enabled) handle { } }',
      '  route("/same-name", Other.Post) { handle { } }',
      '  route("/unavailable-method", Verb.Trace) { handle { } }',
      "}",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "routes",
      routes: [
        {
          offset: source.indexOf("get {}"),
          method: "GET",
          path: "",
          overlappingRouteIndexes: [1],
        },
        { offset: source.indexOf('get("/")'), method: "GET", path: "/" },
        {
          offset: source.indexOf('route("/jobs",'),
          method: "POST",
          path: "/jobs",
        },
        {
          offset: source.indexOf("route(path"),
          method: "DELETE",
          path: "/jobs",
        },
      ],
    });
  },
);

test.skipIf(!realCompiler)(
  "ポート指定で起動する組み込み Ktor の Application ラムダだけを候補にする",
  async () => {
    const source = [
      "import io.ktor.server.engine.embeddedServer as serve",
      "import io.ktor.server.cio.*",
      "import io.ktor.server.routing.*",
      "fun main() {",
      '  serve(CIO, port = 8080, host = "127.0.0.1") {',
      '    routing { get("/embedded") {} }',
      "  }.start(wait = true)",
      "  serve(CIO, 8080) {",
      '    routing { get("/positional-port") {} }',
      "  }",
      "  serve(CIO, rootConfig) {",
      '    routing { get("/unknown-receiver") {} }',
      "  }.start(wait = true)",
      "  other.serve(CIO) {",
      '    routing { get("/qualified") {} }',
      "  }",
      "}",
      "fun shadow(serve: (Any, () -> Unit) -> Unit) {",
      "  serve(CIO) {",
      '    routing { get("/shadowed-engine") {} }',
      "  }",
      "}",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "routes",
      routes: [
        {
          offset: source.indexOf('get("/embedded")'),
          method: "GET",
          path: "/embedded",
        },
        {
          offset: source.indexOf('get("/positional-port")'),
          method: "GET",
          path: "/positional-port",
        },
      ],
    });
  },
);

test.skipIf(!realCompiler)(
  "二重の末尾セレクターを候補から外し、空区間と引数内ラムダが作る固定ルートを衝突判定に含める",
  async () => {
    const source = [
      "import io.ktor.http.HttpMethod",
      "import io.ktor.server.application.Application",
      "import io.ktor.server.routing.*",
      "fun Application.module() = routing(configuration = {",
      '  route("/a/") { post("/") {} }',
      '  post("/{id}/") {}',
      '  post("/users/{id}") {}',
      '  post("/users//latest") {}',
      '  post(path = "/users/named", body = {})',
      '  post(body = {}, path = "/users/reordered")',
      '  route(path = "//group/", build = { post("entry", {}) })',
      '  route(method = HttpMethod.Post, build = { handle {} }, path = "/users/explicit")',
      '  post("/users/latest!") {}',
      '  post("/users/日本%20語") {}',
      "})",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "routes",
      routes: [
        {
          offset: source.indexOf('post("/{id}/")'),
          method: "POST",
          path: "/{id}/",
        },
        {
          offset: source.indexOf('post("/users/{id}")'),
          method: "POST",
          path: "/users/{id}",
          overlappingRouteIndexes: [2, 3, 4, 6, 7, 8],
        },
        {
          offset: source.indexOf('post("/users//latest")'),
          method: "POST",
          path: "/users/latest",
        },
        {
          offset: source.indexOf('post(path = "/users/named"'),
          method: "POST",
          path: "/users/named",
        },
        {
          offset: source.indexOf('post(body = {}, path = "/users/reordered")'),
          method: "POST",
          path: "/users/reordered",
        },
        {
          offset: source.indexOf('post("entry", {})'),
          method: "POST",
          path: "/group/entry",
        },
        {
          offset: source.indexOf("route(method = HttpMethod.Post"),
          method: "POST",
          path: "/users/explicit",
        },
        {
          offset: source.indexOf('post("/users/latest!")'),
          method: "POST",
          path: "/users/latest!",
        },
        {
          offset: source.indexOf('post("/users/日本%20語")'),
          method: "POST",
          path: "/users/日本%20語",
        },
      ],
    });
  },
);

test.skipIf(!realCompiler).each([
  [
    "名前付きインポート",
    "import io.ktor.server.application.install as use\nimport io.ktor.server.routing.IgnoreTrailingSlash as Ignore",
    "use(plugin = Ignore)",
  ],
  ["標準のワイルドカード", "", "install(IgnoreTrailingSlash)"],
  ["完全修飾名", "", "install(io.ktor.server.routing.IgnoreTrailingSlash)"],
])(
  "IgnoreTrailingSlash を%sから認識したファイルでは下書きを止める",
  async (_, imports, install) => {
    const source = [
      "import io.ktor.server.application.*",
      "import io.ktor.server.routing.*",
      imports,
      "fun Application.module() {",
      install,
      'routing { post("/jobs") {}; post("/jobs/") {} }',
      "}",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "trailingSlashPlugin",
    });
  },
);

test.skipIf(!realCompiler)(
  "同じファイルに実行中のマウント先に依存する二重のルート末尾があると候補を止める",
  async () => {
    const source = [
      "import io.ktor.server.application.*",
      "import io.ktor.server.routing.*",
      "fun Application.module() = routing {",
      'route("/") { get("/") {} }',
      'get("/") {}',
      "}",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "ambiguousRoot",
    });
  },
);

test.skipIf(!realCompiler)(
  "Ktor のハンドラー指定や固定区間の表記にかかわらず、可変ルートと競合する宣言を返す",
  async () => {
    const declarations = [
      'post("/users/{id}") {}',
      'post<String>("/users/all") { _ -> }',
      'post("/users/registered", handler)',
      'post(body = handler, path = "/users/registered-named")',
      'post("/users/latest[stable]") {}',
      'post("/users/latest*") {}',
      'post("/users/%7Bliteral%7D") {}',
      'post("/users/cat%3Fdog%23bird") {}',
      'route("/tasks", HttpMethod.Post) { handle(handler) }',
      'route("/uploads") { put<String>(handler) }',
      'patch<String>(body = handler, path = "/body")',
      'post("/users/a\uFEFFb") {}',
      'get<String>("/invalid-overload") {}',
    ];
    const source = [
      "import io.ktor.http.HttpMethod",
      "import io.ktor.server.application.Application",
      "import io.ktor.server.routing.*",
      "fun Application.module() = routing {",
      ...declarations,
      "}",
    ].join("\n");
    expect(
      await inspectKtorRoutes(source, AbortSignal.timeout(10_000)),
    ).toEqual({
      kind: "routes",
      routes: [
        {
          method: "POST",
          path: "/users/{id}",
          overlappingRouteIndexes: [1, 2, 3, 4, 5, 6, 7, 11],
        },
        { method: "POST", path: "/users/all" },
        { method: "POST", path: "/users/registered" },
        { method: "POST", path: "/users/registered-named" },
        { method: "POST", path: "/users/latest%5Bstable%5D" },
        { method: "POST", path: "/users/latest*" },
        { method: "POST", path: "/users/%7Bliteral%7D" },
        { method: "POST", path: "/users/cat%3Fdog%23bird" },
        { method: "POST", path: "/tasks" },
        { method: "PUT", path: "/uploads" },
        { method: "PATCH", path: "/body" },
        { method: "POST", path: "/users/a%EF%BB%BFb" },
      ].map((route, index) => ({
        ...route,
        offset: source.indexOf(
          index === 9 ? "put<String>" : declarations[index]!,
        ),
      })),
    });
  },
);
