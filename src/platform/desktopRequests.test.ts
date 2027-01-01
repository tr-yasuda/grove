import { errorWithMessage } from "../../test/errorWithMessage.ts";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Service } from "../service.ts";
import { dispatchDesktopRequest } from "./desktopRequests.ts";

const invalidPath = "作業ツリー内の相対パスを指定してください。";
const invalidRevision = "Git オブジェクト ID は省略せずに指定してください。";
const sessionId = "test-session";
const webpackRequestId = "14510967-f313-499e-ae78-6c695a1cd3da";
const comment = {
  path: "src/hello.ts",
  oldPath: "src/hello.ts",
  base: "0".repeat(40),
  target: "a".repeat(64),
  side: "new",
  start: 1,
  end: 1,
  code: "const hello = true;",
  text: "挨拶を変更",
};

const service = new Service(":memory:", () => {});
const handlers = {
  ...service.api,
  takeDesktopOpen: vi.fn(async () => undefined),
  discardDesktopOpen: vi.fn(),
  prepareVitePreview: vi.fn(async () => ({ kind: "unavailable" as const })),
  cancelVitePreviewApproval: vi.fn(),
  startVitePreview: vi.fn(() => ({ kind: "unavailable" as const })),
  vitePreviewStatus: vi.fn(),
  readVitePreviewException: vi.fn(),
  reloadVitePreview: vi.fn(() => false),
  stopVitePreview: vi.fn(),
  flushDraftStorage: vi.fn(),
  reloadRenderer: vi.fn(async () => {}),
  setDialogLanguage: vi.fn(),
  pluginCatalog: vi.fn(async () => "[]"),
  choose: vi.fn(async () => undefined),
  chooseSpringProjectParent: vi.fn(async () => undefined),
  renderMarkdownPdf: vi.fn(
    async (_html: string) => new Uint8Array([37, 80, 68, 70]),
  ),
  chooseComparisonFolders: vi.fn(),
  refreshComparisonFolders: vi.fn(),
  readFolderDifference: vi.fn(),
  closeFolderComparison: vi.fn(),
  chooseTextMateBundle: vi.fn(async () => undefined),
  terminalDrained: vi.fn(),
  input: vi.fn(),
  terminal: vi.fn(async () => {}),
};

afterAll(() => service.store.db.close());

afterEach(() => {
  vi.restoreAllMocks();
});

it("コミット履歴の期間は片側と同日を受け付け、不正な日付・期間・タイムゾーンを拒否する", async () => {
  const search = vi
    .spyOn(handlers, "gitCommitHistorySearch")
    .mockResolvedValue({ commits: [], next: null, shallow: false });
  const request = "1c194bd2-b964-4007-a524-1d3c84cae611";
  const criteria = { tip: "a".repeat(40), path: null, query: "", author: "" };
  const dates = { from: "2026-12-28", through: "2026-12-28", timeZone: "UTC" };

  for (const invalidDates of [
    { ...dates, from: "2026-02-29" },
    { ...dates, through: "2026-12-28T00:00:00Z" },
    { ...dates, from: "2026-12-29" },
    { ...dates, from: "", through: "" },
    { ...dates, timeZone: "Invalid/Time_Zone" },
  ])
    expect(() =>
      dispatchDesktopRequest(handlers, "gitCommitHistorySearch", [
        sessionId,
        { ...criteria, dates: invalidDates },
        null,
        request,
      ]),
    ).toThrow(errorWithMessage("引数が不正"));
  expect(search).not.toHaveBeenCalled();

  for (const query of [
    criteria,
    { ...criteria, dates },
    { ...criteria, dates: { ...dates, through: "" } },
    { ...criteria, dates: { ...dates, from: "" } },
  ]) {
    await dispatchDesktopRequest(handlers, "gitCommitHistorySearch", [
      sessionId,
      query,
      null,
      request,
    ]);
    expect(search).toHaveBeenLastCalledWith(sessionId, query, null, request);
  }
});

it("端末からの要求は、受信口を持たない画面では受理しない", () => {
  expect(() =>
    dispatchDesktopRequest(
      { ...handlers, takeDesktopOpen: undefined },
      "takeDesktopOpen",
      [],
    ),
  ).toThrow(errorWithMessage("無効なリクエスト"));
});

it("端末の列の厳密な検査は明示指定だけを受け付ける", () => {
  expect(() =>
    dispatchDesktopRequest(handlers, "readWorktreeLocation", [
      { session: sessionId, path: "file", line: 1, column: 1 },
      false,
    ]),
  ).toThrow(errorWithMessage("引数が不正"));
});

it("文字列以外のキー、継承したメソッド、未定義の操作を実行前に拒否する", () => {
  const list = vi.spyOn(handlers, "list");
  for (const operation of [
    ["list"],
    { toString: () => "list" },
    "__proto__",
    "constructor",
    "unknown",
    undefined,
  ])
    expect(() => dispatchDesktopRequest(handlers, operation, [])).toThrow(
      errorWithMessage("無効なリクエスト"),
    );
  expect(list).not.toHaveBeenCalled();
});

it("ファイル読み込みの任意の上限は正の整数だけを受け付ける", async () => {
  const read = vi.spyOn(handlers, "read").mockResolvedValue("body");
  for (const invalidLimit of [-1, 0, 1.2, "256", Infinity])
    expect(() =>
      dispatchDesktopRequest(handlers, "read", [
        sessionId,
        "main.css",
        invalidLimit,
      ]),
    ).toThrow("引数が不正です（read）。");
  expect(read).not.toHaveBeenCalled();
  expect(
    await dispatchDesktopRequest(handlers, "read", [
      sessionId,
      "main.css",
      256,
    ]),
  ).toBe("body");
  expect(read).toHaveBeenCalledExactlyOnceWith(sessionId, "main.css", 256);
});

it("Webpack の検索範囲と移動時に再照合する設定パスを検証する", () => {
  const lookup = vi.spyOn(handlers, "webpackImport");
  const open = vi.spyOn(handlers, "readWorktreeLocation");
  for (const request of [
    { source: 'import "entry";', offset: -1 },
    { source: 'import "entry";', offset: 1.25 },
    { source: "x".repeat(1_048_577), offset: 0 },
    { source: "", offset: 0, config: "../outside" },
  ]) {
    expect(() =>
      dispatchDesktopRequest(handlers, "webpackImport", [
        sessionId,
        "app.ts",
        { sourceVersion: comment.target, ...request },
        webpackRequestId,
      ]),
    ).toThrow("引数が不正です（webpackImport）。");
  }
  const location = {
    session: sessionId,
    path: "entry.js",
    line: 1,
    sourceFile: { path: "app.ts", version: comment.target },
    webpackAlias: {
      requestId: webpackRequestId,
      specifier: "entry",
      configPath: "../webpack.config.js",
      configVersion: comment.target,
    },
  };
  expect(() =>
    dispatchDesktopRequest(handlers, "readWorktreeLocation", [location]),
  ).toThrow(invalidPath);
  expect(lookup).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("デスクトップ操作はどのハンドラーでも実行前に引数を検証する", () => {
  const invalidRequests = {
    compareHelmChart: [
      sessionId,
      crypto.randomUUID(),
      {
        chart: "../Chart.yaml",
        release: "preview",
        namespace: "default",
        values: [],
      },
    ],
    cancelHelmChartComparison: [sessionId, "bad"],
    prepareQuarkusDev: [sessionId, "unexpected"],
    cancelQuarkusDev: [sessionId, "bad"],
    startQuarkusDev: [sessionId, "bad"],
    quarkusDevStatus: [],
    stopQuarkusDev: [sessionId, "bad"],
    prepareTomcatWar: [sessionId, "app.war", "relative-tomcat"],
    cancelTomcatWar: [sessionId, "bad"],
    startTomcatWar: [sessionId, "bad"],
    tomcatWarStatus: [],
    probeTomcatWar: [sessionId, "bad"],
    stopTomcatWar: [sessionId, "bad"],
    takeDesktopOpen: ["unexpected"],
    discardDesktopOpen: ["unexpected"],
    prepareVitePreview: [sessionId, "http://127.0.0.1:5173"],
    cancelVitePreviewApproval: [sessionId, "bad"],
    startVitePreview: [sessionId, "bad"],
    vitePreviewStatus: [],
    readVitePreviewException: [sessionId, sessionId, 0],
    reloadVitePreview: [sessionId, 5173],
    stopVitePreview: [sessionId, "bad"],
    prepareNodeRun: [
      sessionId,
      "x.mjs",
      { version: "bad", mode: "debug", args: [], breakpoints: [] },
    ],
    prepareShellRun: [
      sessionId,
      "x.sh",
      { version: "a".repeat(64), args: ["bad\0arg"] },
    ],
    prepareGroovyRun: [
      sessionId,
      "x.groovy",
      { version: "a".repeat(64), args: ["bad\0arg"] },
    ],
    cancelNodeRunPreview: [sessionId, "bad"],
    startNodeRun: [sessionId, "bad"],
    runningPrograms: [sessionId],
    isRunningProgram: [sessionId, "bad"],
    nodeRunState: [""],
    moveNodeRun: [sessionId, "bad", "bad", "evaluate"],
    inspectNodeFrame: [sessionId, "bad", "bad", -1],
    inspectNodeValue: [
      sessionId,
      "c964640b-2c1e-47bc-a84a-d47ae2340ea0",
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
      0,
      "not-a-handle",
    ],
    stopNodeRun: [sessionId, "bad"],
    languageServerPrepare: [
      "id",
      { executable: "relative", args: [], language: "go", suffix: ".go" },
    ],
    languageServerCancelPrepare: ["id", "bad-token"],
    languageServerStart: ["id", "bad-token"],
    languageServerStatus: [70],
    languageServerStop: ["id", "bad-token"],
    languageServerSync: [
      "id",
      "bad-token",
      { path: "../file", view: 1, version: 1, text: "" },
    ],
    languageServerSaved: [
      "id",
      "bad-token",
      { path: "../file", view: 1, version: 1, text: "" },
    ],
    languageServerClose: ["id", "bad-token", -1],
    languageServerDiagnostics: ["id", "bad-token", 1, 1, -1],
    languageServerQuery: [
      "id",
      "bad-token",
      {},
      "rename",
      { line: 0, character: 0 },
    ],
    languageServerJavaSource: [
      sessionId,
      crypto.randomUUID(),
      "jdt://contents/library.jar/example/Example.java?=example",
      crypto.randomUUID(),
    ],
    languageServerCallHierarchy: [
      sessionId,
      crypto.randomUUID(),
      { path: "file.go", view: 1, version: 1, text: "" },
      {
        kind: "incoming",
        id: "jdt://contents/library.jar/Example.java?=example",
      },
      crypto.randomUUID(),
    ],
    languageServerDocumentSymbols: [
      sessionId,
      crypto.randomUUID(),
      { path: "file.go", view: 1, version: 1, text: "" },
      { line: 0, character: 0 },
    ],
    languageServerPrepareJavaBuild: [
      "id",
      "bad-token",
      { path: "src/Code.java", text: "", version: 1, view: 1 },
    ],
    languageServerStartJavaBuild: ["id", "bad-token", "bad-token"],
    languageServerCancelJavaBuild: ["id", "bad-token", "bad-token"],
    languageServerCancelQuery: ["id", "bad-token", "bad-token"],
    flushDraftStorage: [false],
    reloadRenderer: ["https://example.invalid/"],
    setDialogLanguage: ["unknown"],
    choose: [false],
    chooseSpringProjectParent: ["/existing"],
    renderMarkdownPdf: ["<p>原稿</p>", "/tmp/保存先.pdf"],
    chooseComparisonFolders: ["/tmp"],
    refreshComparisonFolders: [webpackRequestId, "/tmp"],
    readFolderDifference: [webpackRequestId, webpackRequestId, "../file"],
    closeFolderComparison: [""],
    chooseTextMateBundle: ["/existing.tmbundle"],
    springProjectStatus: [false],
    dismissSpringProjectResult: [false],
    springInitializrOptions: ["https://example.invalid"],
    createSpringProject: [
      {
        parentId: crypto.randomUUID(),
        artifactId: "../existing",
        groupId: "com.example",
        bootVersion: "4.2.1",
        javaVersion: "21",
        dependencies: ["web"],
      },
    ],
    pluginCatalog: ["file:///catalog.json"],
    list: [""],
    composeConfig: [
      sessionId,
      crypto.randomUUID(),
      { files: ["../outside.yaml"], profiles: [] },
    ],
    composeStatus: [sessionId, "not-a-request-id"],
    composeCancel: [sessionId],
    kubernetesCancel: [sessionId, "stale"],
    kubernetesPodStatus: [
      sessionId,
      crypto.randomUUID(),
      {
        server: "https://kubernetes.invalid",
        namespace: "Payments",
        pod: "receipts_7",
        token: "",
        ca: "",
      },
    ],
    kubernetesPodLogs: [
      sessionId,
      crypto.randomUUID(),
      {
        server: "https://kubernetes.invalid",
        namespace: "payments",
        pod: "receipts-7",
        token: "",
        ca: "",
      },
      { container: "../another-container", kind: "previous", uid: "fixture" },
    ],
    composeLogs: [
      sessionId,
      crypto.randomUUID(),
      {
        context: { name: "default", host: "ssh://remote.invalid" },
        container: {
          id: "a".repeat(64),
          project: "orders",
          service: "api",
          name: "orders-api-1",
        },
      },
    ],
    httpPreview: ["session", "api.http", "invalid", "", 1],
    httpMockStart: [
      sessionId,
      { method: "CONNECT", path: "/", status: 200, body: "null" },
    ],
    httpMockUpdate: [
      sessionId,
      crypto.randomUUID(),
      { status: "503", body: "null" },
    ],
    httpMockStatus: [false],
    httpMockStop: [sessionId, "invalid"],
    httpSend: [
      sessionId,
      "api.http",
      crypto.randomUUID(),
      "http://127.0.0.1:3000/",
    ],
    httpCancel: ["session", "api.http", "invalid"],
    gitlabProjects: [],
    gitlabReview: [sessionId, "https://gitlab.com/group/project", 7],
    gitlabDraft: [sessionId, "group/project", 7, ["bad-fingerprint"], "ja"],
    githubLocal: [],
    githubOverview: ["owner/.."],
    githubPullTarget: ["owner/repo", 0],
    githubIssue: ["owner/project", -1],
    githubPull: ["owner/project", 1.1],
    githubLogs: ["owner/project", 1],
    githubBranch: ["owner/project", ""],
    githubViewer: ["unexpected"],
    githubExecute: [sessionId, "owner/project", { kind: "merge", number: 1 }],
    githubAcknowledge: [sessionId, ""],
    githubCreate: [sessionId, "owner/project", "pull", 1],
    githubLink: [
      sessionId,
      { repo: "../bad", number: 1, ci: "", unresolved: 0 },
    ],
    pendingSessions: [1],
    recoverSession: [false],
    forgetPendingSession: [],
    create: ["", "empty path"],
    impact: [sessionId, comment.target, false],
    impactSource: [sessionId, comment.target, "app.ts", 0, "a".repeat(64)],
    compareJobs: [
      sessionId,
      comment.target,
      comment.base,
      "a".repeat(64),
      "../capture.png",
    ],
    jobComparisons: [false],
    jobComparisonScreenshots: [sessionId, "invalid-batch"],
    removeJobComparisonScreenshots: [sessionId, "invalid-batch"],
    forkSession: [sessionId, comment.target, false],
    forkHistory: [sessionId, -1],
    rename: [sessionId, null],
    archive: [sessionId, "false"],
    initialDraftStored: [],
    detail: [sessionId, Number.NaN],
    usageHistory: [sessionId, -1],
    history: [-1],
    run: [sessionId, "private prompt", [1]],
    submitPrompt: [sessionId, "private prompt", "invalid receipt"],
    promptAccepted: [sessionId, "invalid receipt"],
    retryOutcome: [],
    interrupt: [sessionId, true],
    answer: [sessionId, "approval", { allow: true }],
    note: [sessionId, { ...comment, start: 0 }],
    reanchor: [sessionId, "note", comment.target, comment.base, 0],
    discard: [sessionId],
    diagnose: [new Uint8Array()],
    lombokSource: [
      sessionId,
      "../Product.java",
      crypto.randomUUID(),
      "",
      "a".repeat(64),
    ],
    cancelLombokSource: ["invalid"],
    javaFileStructure: [
      crypto.randomUUID(),
      "class Example {}",
      "../Example.java",
    ],
    cancelJavaFileStructure: ["invalid"],
    springMvcEndpoints: [
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
      "",
      "../Controller.java",
    ],
    cancelSpringMvcEndpoints: ["invalid"],
    openFeignEndpoints: [
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
      "",
      "../Client.java",
    ],
    cancelOpenFeignEndpoints: ["invalid"],
    jakartaRestEndpoints: [crypto.randomUUID(), "", "../Products.java"],
    cancelJakartaRestEndpoints: ["invalid"],
    micronautHttpEndpoints: [crypto.randomUUID(), "", "../Products.java"],
    cancelMicronautHttpEndpoints: ["invalid"],
    springKafkaTopics: [sessionId, "../Producer.java", crypto.randomUUID(), ""],
    javaHierarchy: [sessionId, "../Payment.java", crypto.randomUUID(), "", 0],
    javaMethodHierarchy: [
      sessionId,
      "../Payment.java",
      crypto.randomUUID(),
      "",
      0,
    ],
    cancelJavaHierarchy: [sessionId, "invalid"],
    cancelJavaMethodHierarchy: [sessionId, "invalid"],
    springPointcutDeclaration: [
      sessionId,
      "../Audit.java",
      crypto.randomUUID(),
      "",
      0,
    ],
    cancelSpringPointcutDeclaration: [sessionId, "invalid"],
    cancelSpringBeanCandidates: [sessionId, "invalid"],
    springBeanCandidates: [
      sessionId,
      "../Consumer.java",
      crypto.randomUUID(),
      "",
      0,
    ],
    searchCdiInjection: [
      sessionId,
      "../Consumer.java",
      crypto.randomUUID(),
      "",
      0,
    ],
    cancelCdiInjection: [sessionId, "invalid"],
    cancelSpringKafkaTopics: [sessionId, "invalid"],
    javaCodePattern: [
      "ef1b9182-dba3-4c89-be11-b02980232ea9",
      "Test.java",
      {
        text: "",
        pattern: "x()",
        replace: { expression: "y()", ranges: [{ start: -1, end: 4 }] },
      },
    ],
    cancelJavaCodePattern: ["invalid"],
    javaValueFlow: [
      "ef1b9182-dba3-4c89-be11-b02980232ea9",
      "Test.java",
      { text: "", offset: 1 },
    ],
    cancelJavaValueFlow: ["invalid"],
    jpaDeclarations: [
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
      "",
      "../Order.java",
    ],
    searchJpaDeclarations: [
      sessionId,
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
      { path: "Order.java", source: "", directory: "../other" },
    ],
    servletMappings: [
      sessionId,
      "WEB-INF/web-fragment.xml",
      crypto.randomUUID(),
      "",
      true,
    ],
    fxmlReferences: [sessionId, "view.xml", crypto.randomUUID(), ""],
    cancelFxmlReferences: [sessionId, "invalid"],
    cancelServletMappings: [sessionId, "invalid"],
    faceletsReferences: [sessionId, "view.xml", crypto.randomUUID(), ""],
    cancelFaceletsReferences: [sessionId, "invalid"],
    searchJpaRepositoryProperties: [
      sessionId,
      crypto.randomUUID(),
      { path: "../CustomerRepository.java", source: "" },
    ],
    searchHqlDeclarations: [
      sessionId,
      crypto.randomUUID(),
      { path: "../BookQueries.java", source: "" },
    ],
    searchJakartaFindFields: [
      sessionId,
      crypto.randomUUID(),
      { path: "../InvoiceRepository.java", source: "" },
    ],
    cancelJpaInspection: ["invalid"],
    findCustomElementRegistrations: [
      sessionId,
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
      { path: "../index.html", version: "0".repeat(64), source: "", cursor: 0 },
    ],
    cancelCustomElementSearch: [sessionId, "invalid"],
    findAngularJsControllers: [
      sessionId,
      "e0dc23b4-e815-42de-863b-2bb2d11fb029",
      {
        path: "../outside.html",
        version: comment.target,
        source: "<p></p>",
        cursor: 0,
      },
    ],
    cancelAngularJsControllerSearch: [sessionId, "invalid"],
    checkKotlin: [
      sessionId,
      "src/sample.kt",
      "invalid request ID",
      "private source",
    ],
    cancelKotlinCheck: [sessionId, "invalid request ID"],
    checkShell: [
      sessionId,
      "../outside.sh",
      "invalid request ID",
      "private source",
    ],
    cancelShellCheck: [sessionId, "invalid request ID"],
    searchKotlinCodePattern: [
      sessionId,
      "invalid request ID",
      "val found = 1",
      "1",
    ],
    cancelKotlinCodePattern: ["invalid request ID"],
    inspectKtorRoutes: [sessionId, "invalid request ID", "private source"],
    cancelKtorRoutes: ["invalid request ID"],
    analyzeJfr: [sessionId, "../outside.jfr", "invalid request ID"],
    chooseJfr: [sessionId, "invalid request ID", "/outside.jfr"],
    cancelJfrAnalysis: [sessionId, "invalid request ID"],
    prepareEslint: [sessionId, false],
    runEslint: [sessionId, "src/app.js", "invalid", "private source"],
    cancelEslint: [sessionId, "invalid"],
    prepareStylelint: [sessionId, "../outside.css"],
    runStylelint: [sessionId, "src/app.css", "invalid", "private source"],
    cancelStylelint: [sessionId, "invalid"],
    prepareJshint: [sessionId, "../outside.js"],
    runJshint: [sessionId, "src/demo.js", "invalid", "private source"],
    cancelJshint: [sessionId, "invalid"],
    preparePrettier: [sessionId, false],
    runPrettier: [sessionId, "src/app.js", "invalid", "private source"],
    cancelPrettier: [sessionId, "invalid"],
    prepareShfmt: [sessionId, "../outside.sh"],
    runShfmt: [sessionId, "src/app.sh", "invalid", "private source"],
    cancelShfmt: [sessionId, "invalid"],
    read: [sessionId, "../secret"],
    readEditorText: [sessionId, "../secret"],
    readWithEncoding: [sessionId, "../secret", "utf-16"],
    dependencyType: [sessionId, "../source.ts", { source: "", offset: 0 }],
    webpackImport: [
      sessionId,
      "../source.ts",
      { source: "", offset: 0, sourceVersion: comment.target },
      webpackRequestId,
    ],
    cancelWebpackImport: [sessionId, "invalid request"],
    readSymbolConfig: [sessionId, "../tsconfig.json"],
    readSymbolSource: [sessionId, "../source.ts"],
    verifySymbolProject: [
      sessionId,
      [],
      [{ path: "../source.ts", version: comment.base }],
      [],
    ],
    verifySymbolConfigs: [
      sessionId,
      [{ path: "../tsconfig.json", version: null }],
    ],
    sqliteSnapshot: [sessionId, "../other.sqlite"],
    sqliteSnapshotPair: [sessionId, "source.sqlite", "../other.sqlite"],
    searchText: [sessionId, "one\ntwo"],
    symbolRenameInventory: [""],
    previewJavaExternalization: [
      sessionId,
      {
        path: "../Example.java",
        version: comment.target,
        start: 0,
        end: 1,
        key: "screen.title",
      },
    ],
    applyJavaExternalization: [sessionId, "invalid"],
    cancelJavaExternalizationPreview: [sessionId, "invalid"],
    previewSymbolRename: [
      sessionId,
      {
        inventory: comment.target,
        configs: [{ path: "tsconfig.json", version: comment.target }],
        sources: [{ path: "main.ts", version: comment.target }],
        files: [
          {
            path: "../outside.ts",
            edits: [{ start: 0, before: "a", after: "b" }],
          },
        ],
      },
    ],
    previewTextReplacement: [
      sessionId,
      {
        query: "old",
        replacement: "new",
        rows: [
          {
            path: "../outside",
            line: 1,
            version: "0".repeat(64),
            identity: "0".repeat(64),
          },
        ],
      },
    ],
    applyTextReplacement: [sessionId, "bad key"],
    applySymbolRename: [sessionId, "bad key"],
    textReplacementStatus: [""],
    cancelTextReplacementPreview: [sessionId, "bad key"],
    readTextReplacementBackup: [sessionId, "bad batch", "bad file"],
    restoreTextReplacement: [sessionId, "bad batch", "bad file"],
    searchTodos: [
      sessionId,
      { scope: "changed", marker: "all", filter: "one\ntwo" },
    ],
    cancelTextSearch: [sessionId, "missing request ID"],
    javaBundleReference: [
      sessionId,
      { path: "../Messages.java", version: "c".repeat(64), line: 1, column: 1 },
      "b1bf07fc-079e-41a6-9ac0-abfd892a3314",
    ],
    cancelJavaBundleReference: [sessionId, "bad-token"],
    resourceBundle: [
      sessionId,
      { path: "messages.properties", root: "../messages.properties" },
    ],
    angularRelatedFiles: [
      sessionId,
      "../component.ts",
      comment.target,
      "e0dc23b4-e815-42de-863b-2bb2d11fb029",
    ],
    jspInclude: [
      sessionId,
      "../src/main/webapp/index.jsp",
      comment.target,
      1,
      1,
      "c964640b-2c1e-47bc-a84a-d47ae2340ea0",
    ],
    cancelJspInclude: [sessionId, "bad-token"],
    jspBean: [
      sessionId,
      "../src/main/webapp/index.jsp",
      comment.target,
      1,
      1,
      "c964640b-2c1e-47bc-a84a-d47ae2340ea0",
    ],
    cancelJspBean: [sessionId, "bad-token"],
    thymeleafFragment: [
      sessionId,
      "index.html",
      "bad-version",
      1,
      1,
      "c964640b-2c1e-47bc-a84a-d47ae2340ea0",
    ],
    cancelThymeleafFragment: [sessionId, "bad-token"],
    cancelAngularRelatedFiles: [sessionId, "bad-token"],
    nextRoutes: [sessionId, "bad-token"],
    cancelNextRoutes: [sessionId, "bad-token"],
    readWorktreeLocation: [{ session: sessionId, path: "file", line: 0 }],
    write: [sessionId, "file", "original", null],
    listFlywayCallbackEvents: [sessionId],
    previewFlywaySql: [
      sessionId,
      { kind: "versioned", folder: ".", version: 2, description: "orders" },
    ],
    createFlywaySql: [sessionId, "bad evidence"],
    cancelFlywaySqlPreview: [sessionId, "bad evidence"],
    indentation: [sessionId, ".git/index"],
    image: [sessionId, false],
    bytecode: [sessionId, []],
    cancelJavaBinaryView: [sessionId, "invalid request"],
    javaBinaryView: [
      sessionId,
      "library.jar",
      {
        mode: "source",
        archive: { entry: "Sample.class", archiveVersion: "invalid version" },
      },
      sessionId,
    ],
    prepareGradleTestDebug: [
      sessionId,
      {
        report: "../other/build/test-results/test/TEST-demo.Test.xml",
        reportVersion: "a".repeat(64),
        className: "demo.Test",
        method: "test",
        line: 4,
      },
    ],
    prepareJavaRun: [
      sessionId,
      "Example.java",
      { mode: "run", args: [0], breakpoints: [], version: "a".repeat(64) },
    ],
    cancelJavaRunReview: [sessionId, "invalid"],
    startJavaRun: [sessionId, "invalid"],
    javaRunState: [sessionId, true],
    inspectJavaRunValue: [sessionId, "bad-execution", "bad-pause", 0, -1],
    moveJavaRun: [sessionId, "invalid", "invalid", "evaluate"],
    stopJavaRun: [sessionId, 123],
    jobs: [""],
    runModuleTask: [sessionId, comment.target.padEnd(64, "0"), "../outside"],
    runKarmaTask: [sessionId, comment.target.padEnd(64, "0"), "../outside"],
    karmaResult: [sessionId, "not-a-run-id"],
    measureReviewCoverage: [
      sessionId,
      "src/price.ts",
      comment.target,
      "not-a-source-fingerprint",
      "1c194bd2-b964-4007-a524-1d3c84cae611",
    ],
    cancelReviewCoverage: [sessionId, "not-a-coverage-run"],
    gradleCatalog: [sessionId, "build.gradle.kts", comment.target, 0, 1],
    mavenDependencyDeclaration: [
      sessionId,
      comment.target,
      "../outside",
      { groupId: "org.example", artifactId: "api", type: "jar" },
    ],
    mavenPom: [sessionId, "pom.xml", comment.target, 0, 1],
    previewGradleDependencies: [sessionId, { modulePath: "../outside" }],
    runGradleDependencies: [sessionId, "not-a-confirmation"],
    previewGradleTask: [sessionId, { taskPath: ":app:verify\ud800" }],
    runGradleTask: [sessionId, "not-a-confirmation"],
    cancelGradleConfirmation: [sessionId, "not-a-confirmation"],
    previewTaskRerun: [sessionId, 0],
    rerunTask: [sessionId, 1, "not-a-job", comment.base],
    quintChecks: [sessionId, "model.qnt", "--help"],
    inspect: [null],
    worktreeUsage: [sessionId, "/foreign"],
    candidateIndex: [],
    createCandidates: [sessionId, comment.target, "test", 5],
    candidateBoard: ["invalid"],
    reviewCandidate: ["invalid", sessionId, comment.target],
    compareLiquibase: [
      sessionId,
      { base: comment.base, changelog: "../outside.xml", searchRoot: "." },
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
    ],
    cancelLiquibase: [sessionId, "not-a-request"],
    compareSpringModulith: [
      sessionId,
      { base: comment.base, target: "HEAD" },
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
    ],
    cancelSpringModulith: [sessionId, "not-a-request"],
    springModulithSource: [
      sessionId,
      {
        revision: comment.base,
        path: "../package-info.java",
        start: 0,
        end: 3,
        version: "a".repeat(64),
        worktree: false,
      },
    ],
    compareKustomize: [
      sessionId,
      { base: comment.base, root: "../outside", overlay: "." },
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
    ],
    cancelKustomize: [sessionId, "not-a-request"],
    compareFlywayMigrations: [
      sessionId,
      { base: comment.base, roots: ["db", "../outside"] },
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
    ],
    cancelFlywayMigrationReview: [sessionId, "not-a-request"],
    gitStagedChanges: [sessionId, "not-a-request"],
    gitStagedCommitRecovery: [""],
    gitStagedCommitAcknowledge: [
      sessionId,
      "1c194bd2-b964-4007-a524-1d3c84cae611",
      "auto",
    ],
    gitStagedCommitRecoveryReady: [""],
    gitStagedCommitPreview: [sessionId, "not-a-request", "料金変更"],
    gitStagedCommit: [
      sessionId,
      "1c194bd2-b964-4007-a524-1d3c84cae611",
      "not-a-request",
      "料金変更",
    ],
    gitStagedFile: [
      sessionId,
      "1c194bd2-b964-4007-a524-1d3c84cae611",
      "../file",
    ],
    gitStagedCancel: [sessionId, "not-a-request"],
    gitStashList: [""],
    gitStashChanges: [
      sessionId,
      "stash@{0}",
      "1c194bd2-b964-4007-a524-1d3c84cae611",
    ],
    gitStashCancel: [sessionId, "bad"],
    gitStashFile: [
      sessionId,
      comment.base,
      "unstaged",
      "../file",
      "1c194bd2-b964-4007-a524-1d3c84cae611",
    ],
    conflictPaths: [sessionId, "/foreign"],
    conflictFile: [sessionId, "../file"],
    stageConflict: [sessionId, "a", "bad"],
    fileStagePaths: [""],
    fileStagePreview: [sessionId, "../file", "stage"],
    fileStageApply: [sessionId, "../file", "stage", "a".repeat(64)],
    fileStageLast: [],
    fileStageUndoPreview: [sessionId, "bad"],
    fileStageUndo: [sessionId, "1c194bd2-b964-4007-a524-1d3c84cae611"],
    partialPaths: [sessionId, "HEAD"],
    partialPreview: [sessionId, "a", "HEAD"],
    partialApply: [sessionId, "a", comment.base, comment.target, -1, "stage"],
    partialLast: [],
    partialUndo: [sessionId, "bad"],
    plan: [{ kind: "start", limit: 0 }],
    compareWorktrees: [sessionId, ""],
    branch: [sessionId, undefined],
    readSpringConfiguration: [sessionId, "../application.properties"],
    previewCherryPick: [sessionId, "HEAD^", sessionId],
    cancelCherryPick: [sessionId, "invalid preview token"],
    applyCherryPick: [sessionId, "invalid preview token"],
    gitLineAuthorChanges: [sessionId, "a".repeat(40), "HEAD", sessionId],
    gitLineAuthors: [
      sessionId,
      "../file",
      { tip: null, source: "text", line: 1 },
      sessionId,
    ],
    gitRevisionRefs: [],
    gitSelectionHistory: [
      sessionId,
      "../file",
      { tip: null, source: "a", start: 1, end: 1 },
      sessionId,
    ],
    gitCommitHistoryRefs: [sessionId, "invalid"],
    gitCommitHistory: [sessionId, "HEAD", "../file", sessionId],
    gitExclusiveCommits: [
      sessionId,
      "HEAD",
      "refs/heads/main",
      "both",
      null,
      sessionId,
    ],
    gitCommitHistorySearch: [
      sessionId,
      { tip: "a".repeat(40), path: null, query: "subject", author: "A" },
      { position: -1, boundary: "b".repeat(40), prefix: "c".repeat(64) },
      sessionId,
    ],
    gitContainingBranches: [sessionId, "HEAD", sessionId],
    gitCommitHistoryChanges: [sessionId, "HEAD", sessionId],
    gitCommitHistoryFile: [
      sessionId,
      comment.base,
      comment.target,
      "../file",
      null,
      sessionId,
    ],
    gitCommitHistoryCancel: [sessionId, "invalid"],
    gitRevisionComparison: [sessionId, false, comment.target],
    gitRevisionFile: [sessionId, comment.base, comment.target, "../file", null],
    cancelJavaTraceRead: [sessionId, "invalid request ID"],
    javaTraceSource: [
      sessionId,
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
      comment.base,
      "../Invoice.java",
    ],
    javaTraceSources: [
      sessionId,
      "bb5b80b9-eedd-46b7-a3af-1a742720f405",
      undefined,
      "example/Invoice.java",
      undefined,
      "../billing",
    ],
    localWorkItems: [""],
    saveLocalWorkItem: [
      sessionId,
      {
        kind: "create",
        itemId: "8dc68a39-17ef-44be-be7a-16eb384f8be3",
        operationId: "479c4041-397c-4514-a252-787ad64732cd",
        title: " ",
      },
    ],
    localWorkItemSaveResult: [sessionId, "not-an-operation-id"],
    localWorkItemDiff: [sessionId, "not-an-item-id", sessionId],
    changes: [sessionId, "HEAD", comment.target],
    lineOrigin: [
      sessionId,
      {
        path: comment.path,
        oldPath: comment.oldPath,
        base: comment.base,
        target: comment.target,
        side: "new",
        line: 0,
        code: comment.code,
      },
    ],
    commitOriginPatch: [sessionId, "HEAD"],
    snapshotFile: [sessionId, comment.base, "../file"],
    sarifSource: [
      sessionId,
      "../file",
      { kind: "supplied", revision: comment.base },
    ],
    checkpointFile: [sessionId, comment.base, "../file"],
    checkCheckpointReplacement: [sessionId, comment.base, "../file"],
    testSource: [sessionId, sessionId, comment.base, "../file"],
    diff: [sessionId, comment.base, comment.target, "file", false],
    terminal: [sessionId, 80, 24, "false"],
    terminalDrained: [sessionId, "wrong"],
    input: [sessionId, 0],
  } satisfies Record<keyof typeof handlers, unknown[]>;
  const specificErrors: Partial<Record<keyof typeof handlers, string>> = {
    lombokSource: invalidPath,
    springKafkaTopics: invalidPath,
    javaHierarchy: invalidPath,
    javaMethodHierarchy: invalidPath,
    springPointcutDeclaration: invalidPath,
    springBeanCandidates: invalidPath,
    searchHqlDeclarations: invalidPath,
    searchJakartaFindFields: invalidPath,
    searchCdiInjection: invalidPath,
    prepareStylelint: invalidPath,
    prepareJshint: invalidPath,
    prepareShfmt: invalidPath,
    checkShell: invalidPath,
    read: invalidPath,
    readEditorText: invalidPath,
    readWithEncoding: invalidPath,
    angularRelatedFiles: invalidPath,
    compareJobs: invalidPath,
    readSpringConfiguration: invalidPath,
    dependencyType: invalidPath,
    webpackImport: invalidPath,
    readSymbolConfig: invalidPath,
    readSymbolSource: invalidPath,
    verifySymbolProject: invalidPath,
    verifySymbolConfigs: invalidPath,
    sqliteSnapshot: invalidPath,
    analyzeJfr: invalidPath,
    sqliteSnapshotPair: invalidPath,
    previewTextReplacement: invalidPath,
    previewSymbolRename: invalidPath,
    previewJavaExternalization: invalidPath,
    javaBundleReference: invalidPath,
    resourceBundle: invalidPath,
    jspInclude: invalidPath,
    jspBean: invalidPath,
    snapshotFile: invalidPath,
    sarifSource: invalidPath,
    checkpointFile: invalidPath,
    checkCheckpointReplacement: invalidPath,
    testSource: invalidPath,
    indentation: invalidPath,
    previewCherryPick: "ブランチ、タグ、またはコミット ID を指定してください。",
    gitLineAuthorChanges: invalidRevision,
    gitLineAuthors: invalidPath,
    gitRevisionFile: invalidPath,
    gitSelectionHistory: invalidPath,
    gitCommitHistory: invalidPath,
    gitCommitHistoryFile: invalidPath,
    gitContainingBranches: invalidRevision,
    gitCommitHistoryChanges: invalidRevision,
    javaTraceSource: invalidPath,
    javaTraceSources: invalidPath,
    searchJpaDeclarations: invalidPath,
    findCustomElementRegistrations: invalidPath,
    findAngularJsControllers: invalidPath,
    searchJpaRepositoryProperties: invalidPath,
    changes: invalidRevision,
    compareLiquibase: invalidPath,
    compareSpringModulith: invalidRevision,
    springModulithSource: invalidPath,
    compareKustomize: invalidPath,
    gitStagedFile: invalidPath,
    gitStashChanges: invalidRevision,
    gitStashFile: invalidPath,
    conflictFile: invalidPath,
    commitOriginPatch: invalidRevision,
    fileStagePreview: invalidPath,
    fileStageApply: invalidPath,
    partialPaths: invalidRevision,
    partialPreview: invalidRevision,
  };
  const observedHandlers: Record<
    keyof typeof handlers,
    (...args: never[]) => unknown
  > = handlers;
  for (const operation of Object.keys(
    invalidRequests,
  ) as (keyof typeof handlers)[]) {
    const invoke = vi.spyOn(observedHandlers, operation);
    expect(
      () =>
        dispatchDesktopRequest(handlers, operation, invalidRequests[operation]),
      operation,
    ).toThrow(
      errorWithMessage(
        specificErrors[operation] ?? `引数が不正です（${operation}）。`,
      ),
    );
    expect(invoke, operation).not.toHaveBeenCalled();
  }
});

it("AngularJS の登録検索は HTML のパスと整数のカーソルだけを受け付ける", () => {
  const find = vi.spyOn(handlers, "findAngularJsControllers");
  const request = "e0dc23b4-e815-42de-863b-2bb2d11fb029";
  const query = {
    path: "index.html",
    version: comment.target,
    source: "<main></main>",
    cursor: 2,
  };
  for (const invalid of [
    { ...query, path: "readme.md" },
    { ...query, cursor: -1 },
    { ...query, cursor: 0.5 },
    { ...query, extra: true },
  ])
    expect(() =>
      dispatchDesktopRequest(handlers, "findAngularJsControllers", [
        sessionId,
        request,
        invalid,
      ]),
    ).toThrow(errorWithMessage("引数が不正です（findAngularJsControllers）。"));
  expect(find).not.toHaveBeenCalled();
});

it("SARIF のソース読み込みは省略していない Git オブジェクト ID を要求する", () => {
  const read = vi.spyOn(handlers, "sarifSource");
  expect(() =>
    dispatchDesktopRequest(handlers, "sarifSource", [
      sessionId,
      comment.path,
      { kind: "supplied", revision: "HEAD" },
    ]),
  ).toThrow(errorWithMessage(invalidRevision));
  expect(read).not.toHaveBeenCalled();
});

it("引数の省略と明示したundefinedを区別し、検証エラーに依頼文を含めない", () => {
  const run = vi.spyOn(handlers, "run").mockImplementation(() => {});
  dispatchDesktopRequest(handlers, "run", [sessionId, "prompt"]);
  dispatchDesktopRequest(handlers, "run", [
    sessionId,
    "",
    ["note"],
    undefined,
    ["consent"],
  ]);
  expect(run.mock.calls).toEqual([
    [sessionId, "prompt"],
    [sessionId, "", ["note"], undefined, ["consent"]],
  ]);
  expect(() =>
    dispatchDesktopRequest(handlers, "run", [
      sessionId,
      "private prompt",
      [],
      null,
    ]),
  ).toThrow(errorWithMessage(/^引数が不正です（run）。$/));
  expect(run).toHaveBeenCalledTimes(2);
  expect(dispatchDesktopRequest(handlers, "history", [])).toEqual([]);
  expect(dispatchDesktopRequest(handlers, "history", [0])).toEqual([]);
});

it("Gitの両オブジェクト形式を受け付け、不正なレビュー項目や逆順の行範囲を拒否する", () => {
  const note = vi.spyOn(handlers, "note").mockImplementation(() => {});
  const invalidNote = "引数が不正です（note）。";
  for (const [invalid, expectedError] of [
    [{ ...comment, sent: true }, invalidNote],
    [{ ...comment, start: 2, end: 1 }, invalidNote],
    [{ ...comment, side: "other" }, invalidNote],
    [{ ...comment, oldPath: "../foreign" }, invalidPath],
    [{ ...comment, target: "HEAD" }, invalidRevision],
  ] as const)
    expect(() =>
      dispatchDesktopRequest(handlers, "note", [sessionId, invalid]),
    ).toThrow(errorWithMessage(expectedError));
  expect(note).not.toHaveBeenCalled();
  dispatchDesktopRequest(handlers, "note", [sessionId, comment]);
  expect(note).toHaveBeenCalledExactlyOnceWith(sessionId, comment);
});

it("旧画面のコミット要求を実行前に拒否する", () => {
  const execute = vi
    .spyOn(handlers, "githubExecute")
    .mockRejectedValue(Error("unexpected"));
  expect(() =>
    dispatchDesktopRequest(handlers, "githubExecute", [
      sessionId,
      "owner/repo",
      {
        kind: "commit",
        branch: "main",
        head: "a".repeat(40),
        tree: "b".repeat(40),
        message: "test",
      },
    ]),
  ).toThrow(errorWithMessage("引数が不正"));
  expect(execute).not.toHaveBeenCalled();
});

it("Java 検査ではパスや任意の JVM オプションを渡せない", () => {
  const inspect = vi.spyOn(handlers, "diagnose").mockResolvedValue([]);
  const options = { locale: "ja", mode: "types", fileName: "Test.java" };
  for (const invalid of [
    { fileName: "../Test.java" },
    { fileName: "dir\\Test.java" },
    { args: [] },
    { mode: "run" },
  ]) {
    expect(() =>
      dispatchDesktopRequest(handlers, "diagnose", [
        "",
        { ...options, ...invalid },
      ]),
    ).toThrow(errorWithMessage(/引数/));
  }
  expect(inspect).not.toHaveBeenCalled();
  dispatchDesktopRequest(handlers, "diagnose", ["", options]);
  expect(inspect).toHaveBeenCalledWith("", options);
});

it("Vite の起動確認を対象のセッションに渡す", async () => {
  await expect(
    dispatchDesktopRequest(handlers, "prepareVitePreview", [sessionId]),
  ).resolves.toEqual({ kind: "unavailable" });
  expect(handlers.prepareVitePreview).toHaveBeenCalledWith(sessionId);
});

it("FXML 参照の移動では Java と FXML の本文の版をそろえて渡す", async () => {
  const read = vi
    .spyOn(handlers, "readWorktreeLocation")
    .mockResolvedValue({ content: "package sample; class Order {}" });
  const location = {
    session: sessionId,
    path: "src/main/java/sample/Order.java",
    line: 1,
    version: "a".repeat(64),
    sourceFile: {
      path: "src/main/resources/order.fxml",
      version: "b".repeat(64),
    },
    fxmlScope: { controller: "sample.Order", version: "c".repeat(64) },
  };

  for (const invalid of [
    { version: undefined },
    { sourceFile: undefined },
    { sourceFile: { ...location.sourceFile, path: "src/order.xml" } },
    { path: "src/main/java/sample/Order.kt" },
  ]) {
    expect(() =>
      dispatchDesktopRequest(handlers, "readWorktreeLocation", [
        { ...location, ...invalid },
      ]),
    ).toThrow(errorWithMessage("引数が不正です（readWorktreeLocation）。"));
  }
  expect(read).not.toHaveBeenCalled();
  await expect(
    dispatchDesktopRequest(handlers, "readWorktreeLocation", [location]),
  ).resolves.toEqual({ content: "package sample; class Order {}" });
  expect(read).toHaveBeenCalledExactlyOnceWith(location);
});

it("Lombok は小文字の .java 拡張子を持つ通常のソースパスだけを受け付ける", () => {
  const preview = vi.spyOn(handlers, "lombokSource");
  for (const path of [
    "src/Product.JAVA",
    "module-info.java",
    "src/package-info.java",
    "Product.class",
  ])
    expect(() =>
      dispatchDesktopRequest(handlers, "lombokSource", [
        sessionId,
        path,
        crypto.randomUUID(),
        "",
        "a".repeat(64),
      ]),
    ).toThrow(errorWithMessage("引数が不正です（lombokSource）。"));
  expect(preview).not.toHaveBeenCalled();
});

it("文字コードを指定する読み込みは対応する文字コードと作業ツリー内のパスを渡す", async () => {
  const read = vi.spyOn(handlers, "readWithEncoding").mockResolvedValue("日本");
  for (const encoding of ["utf-16", "shift_jis"] as const) {
    const request = [sessionId, "manual.txt", encoding];
    await expect(
      dispatchDesktopRequest(handlers, "readWithEncoding", request),
    ).resolves.toBe("日本");
    expect(read).toHaveBeenLastCalledWith(...request);
  }
  expect(() =>
    dispatchDesktopRequest(handlers, "readWithEncoding", [
      sessionId,
      "manual.txt",
      "iso-8859-1",
    ]),
  ).toThrow(errorWithMessage("引数が不正です（readWithEncoding）。"));
  expect(read).toHaveBeenCalledTimes(2);
});

it("Java の値の展開は停止 ID、参照番号、範囲と表示方法を境界で検査する", async () => {
  const execution = "ec0fbf27-49a3-469a-a15e-a157a8bb0463";
  const pause = "094a1b14-ac71-45bc-b7f3-0e6516a8cf82";
  expect(
    await dispatchDesktopRequest(handlers, "inspectJavaRunValue", [
      sessionId,
      execution,
      pause,
      1,
      0,
    ]),
  ).toEqual({ kind: "stale" });
  for (const args of [
    [sessionId, "old run", pause, 1, 0],
    [sessionId, execution, "old pause", 1, 0],
    [sessionId, execution, pause, 0, 0],
    [sessionId, execution, pause, 1025, 0],
    [sessionId, execution, pause, 1, -1],
    [sessionId, execution, pause, 1, 2_147_483_648],
    [sessionId, execution, pause, 1, "0"],
    [sessionId, execution, pause, 1, 0, "unknown"],
  ])
    expect(() =>
      dispatchDesktopRequest(handlers, "inspectJavaRunValue", args),
    ).toThrow(errorWithMessage("引数が不正"));
});

it("Spring Bean の候補検索は保存した Java 本文の範囲にあるカーソルだけを受け付ける", () => {
  const search = vi.spyOn(handlers, "springBeanCandidates");
  const args = [
    sessionId,
    "src/main/java/Consumer.java",
    crypto.randomUUID(),
    "class Consumer {}",
  ];
  for (const offset of [-1, 0.5, 18, "3"]) {
    expect(() =>
      dispatchDesktopRequest(handlers, "springBeanCandidates", [
        ...args,
        offset,
      ]),
    ).toThrow(/引数が不正です/);
  }
  expect(search).not.toHaveBeenCalled();
  dispatchDesktopRequest(handlers, "springBeanCandidates", [...args, 17]);
  expect(search).toHaveBeenCalledWith(...args, 17);
});

it("コード検索と差分の両方で単一行の検索語とモードを検査し、パス限定との併用を拒否する", async () => {
  const search = vi
    .spyOn(handlers, "gitCommitHistorySearch")
    .mockResolvedValue({ commits: [], next: null, shallow: false });
  const changes = vi
    .spyOn(handlers, "gitCommitHistoryChanges")
    .mockResolvedValue({ kind: "missing-parent", parent: "b".repeat(40) });
  const tip = "a".repeat(40);
  const request = crypto.randomUUID();
  const criteria = { tip, path: null, query: "", author: "" };
  const invoke = (code: unknown, path: string | null = null) =>
    dispatchDesktopRequest(handlers, "gitCommitHistorySearch", [
      sessionId,
      { ...criteria, path, code },
      null,
      request,
    ]);
  const show = (code: unknown) =>
    dispatchDesktopRequest(handlers, "gitCommitHistoryChanges", [
      sessionId,
      tip,
      request,
      code,
    ]);
  for (const invalid of [
    { mode: "regex", text: "x" },
    { mode: "count", text: "x", other: true },
    ...["", "a\nb", "a\rb", "a\0b", "x".repeat(257), "\ud800"].map((text) => ({
      mode: "lines",
      text,
    })),
  ]) {
    expect(() => invoke(invalid)).toThrow(errorWithMessage("引数が不正"));
    expect(() => show(invalid)).toThrow(errorWithMessage("引数が不正"));
  }
  expect(() => invoke({ mode: "lines", text: "a" }, "a.ts")).toThrow(
    errorWithMessage("引数が不正"),
  );
  expect(search).not.toHaveBeenCalled();
  expect(changes).not.toHaveBeenCalled();
  for (const code of [
    { mode: "lines", text: "  " },
    { mode: "count", text: "🔍".repeat(128) },
  ]) {
    await invoke(code);
    await show(code);
    expect(search).toHaveBeenLastCalledWith(
      sessionId,
      { ...criteria, code },
      null,
      request,
    );
    expect(changes).toHaveBeenLastCalledWith(sessionId, tip, request, code);
  }
});
it("Markdown の PDF 変換は上限内の本文だけを受け取り、保存先の指定や空の入力を拒否する", async () => {
  const render = (...args: unknown[]) =>
    dispatchDesktopRequest(handlers, "renderMarkdownPdf", args);
  const text = "<p>作業メモ</p>";
  expect(await render(text)).toEqual(new Uint8Array([37, 80, 68, 70]));
  expect(handlers.renderMarkdownPdf).toHaveBeenCalledWith(text);
  for (const args of [
    [],
    [""],
    [true],
    [text, "other.pdf"],
    ["x".repeat(4 * 1024 * 1024 + 1)],
  ]) {
    expect(() => render(...args)).toThrow(
      "引数が不正です（renderMarkdownPdf）。",
    );
  }
  expect(handlers.renderMarkdownPdf).toHaveBeenCalledOnce();
});
