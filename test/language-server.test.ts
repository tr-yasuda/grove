import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CallHierarchyResult } from "../src/modules/lsp/contracts.ts";
import { VueTypeScript } from "../src/modules/lsp/vueTypeScript.ts";
import {
  beforeAll,
  describe,
  expect,
  test,
  vi,
  type TestContext,
} from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { evaluateQuint, quintLines } from "../specs/quintCli.ts";
import { z } from "zod";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { deferred } from "./deferred.ts";

const path = "example.go";
const saved = "package example\n";

async function fixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-lsp-"));
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  const service = new Service(join(root, "profile.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  await mkdir(repo);
  await writeFile(join(repo, path), saved);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "Go の編集中のファイル");
  const request = (key: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      key,
      args,
    );
  return { root, service, repo, session, request };
}

test("選んだ作業ツリーで確認後にだけ言語サーバーを起動し、停止できる", async (context) => {
  const { root, session, request } = await fixture(context);
  const script = join(root, "server.cjs");
  const launched = join(root, "launched");
  await writeFile(
    script,
    `
    const fs = require("node:fs");
    fs.writeFileSync(process.argv[2], process.cwd());
    let pending = Buffer.alloc(0);
    process.stdin.on("data", (bytes) => {
      pending = Buffer.concat([pending, bytes]);
      while (true) {
        const boundary = pending.indexOf("\\r\\n\\r\\n");
        if (boundary === -1) return;
        const size = Number(pending.subarray(0, boundary).toString().split(": ")[1]);
        if (pending.length < boundary + 4 + size) return;
        const message = JSON.parse(pending.subarray(boundary + 4, boundary + 4 + size));
        pending = pending.subarray(boundary + 4 + size);
        if (message.method === "exit") process.exit(0);
        if (message.method === "initialized")
          fs.writeFileSync(process.argv[2] + "-initialized", "received");
        if (!message.id) continue;
        const result = message.method === "initialize"
          ? { capabilities: { textDocumentSync: { openClose: true, change: 1 }, hoverProvider: true } }
          : null;
        const answer = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
        process.stdout.write("Content-Length: " + Buffer.byteLength(answer) + "\\r\\n\\r\\n" + answer);
      }
    });
  `,
  );
  const configuration = {
    executable: process.execPath,
    args: [script, launched],
    language: "go",
    suffix: ".go",
  };
  const preview = await request(
    "languageServerPrepare",
    session.id,
    configuration,
  );
  assert.ok(preview && typeof preview === "object" && "token" in preview);
  await assert.rejects(readFile(launched), { code: "ENOENT" });
  const connection = await request(
    "languageServerStart",
    session.id,
    preview.token,
  );
  assert.ok(connection && typeof connection === "object" && "id" in connection);
  assert.equal(await readFile(launched, "utf8"), session.cwd);
  await vi.waitFor(async () =>
    assert.equal(await readFile(launched + "-initialized", "utf8"), "received"),
  );
  assert.equal(
    await request("languageServerStop", session.id, connection.id),
    true,
  );
  assert.equal(await request("languageServerStatus", session.id), undefined);
});

const usualCapabilities = {
  textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
  hoverProvider: true,
  definitionProvider: true,
  referencesProvider: true,
  completionProvider: {},
};

async function installServer(
  root: string,
  body: string,
  initialization: unknown = { capabilities: usualCapabilities },
  waitForInitializeRelease = false,
  setup = "",
) {
  const executable = join(root, "language-server");
  await writeFile(
    executable,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const marker = process.argv[2];
${setup}
let pending = Buffer.alloc(0);
const frame = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  return "Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body;
};
const send = (message) => {
  const packet = frame(message);
  process.stdout.write(packet.slice(0, 7));
  process.stdout.write(packet.slice(7));
};
const answer = (id, result) => send({ id, result });
const range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 7 },
};
let document;
let delayed;
process.stdin.on("data", (bytes) => {
  pending = Buffer.concat([pending, bytes]);
  while (true) {
    const boundary = pending.indexOf("\\r\\n\\r\\n");
    if (boundary === -1) return;
    const size = Number(pending.subarray(0, boundary).toString().split(": ")[1]);
    if (pending.length < boundary + 4 + size) return;
    const { id, method, params, result } = JSON.parse(pending.subarray(boundary + 4, boundary + 4 + size));
    pending = pending.subarray(boundary + 4 + size);
    if (method === "initialize") {
      if (process.argv[3] === "tsserver-options") {
        fs.writeFileSync(marker + "-options", JSON.stringify(params.initializationOptions));
        fs.writeFileSync(marker + "-initialize", JSON.stringify(params.capabilities.textDocument.implementation ?? {}));
      }
      const documentSymbols = process.argv[3] === "document-symbols";
      if (documentSymbols)
        fs.writeFileSync(marker, JSON.stringify(params.capabilities.textDocument.documentSymbol ?? {}));
      if (process.argv[3] === "implementation")
        fs.writeFileSync(marker + "-initialize", JSON.stringify(params.capabilities.textDocument.implementation ?? {}));
      const capabilities = ${JSON.stringify(initialization)};
      if (documentSymbols) capabilities.capabilities.documentSymbolProvider = { label: "Declarations" };
      if (${waitForInitializeRelease}) {
        fs.writeFileSync(marker + "-initializing", "waiting");
        const timer = setInterval(() => {
          if (!fs.existsSync(marker + "-release")) return;
          clearInterval(timer);
          answer(id, capabilities);
        }, 10);
      } else answer(id, capabilities);
    } else if (method === "shutdown") {
      if (process.argv[3] === "slow-shutdown")
        setTimeout(() => answer(id, null), 200);
      else answer(id, null);
    } else if (method === "exit") {
      process.exit(0);
    } else {
      ${body}
    }
  }
});
`,
    { mode: 0o700 },
  );
  return {
    executable,
    config: {
      executable,
      args: [join(root, "marker")],
      language: "go",
      suffix: ".go",
    },
  };
}

async function connect(
  service: Service,
  session: string,
  config: Parameters<Service["api"]["languageServerPrepare"]>[1],
) {
  const approval = await service.api.languageServerPrepare(session, config);
  const connection = await service.api.languageServerStart(
    session,
    approval.token,
  );
  assert.equal(connection.state, "connected", JSON.stringify(connection));
  return connection.id;
}

test.skipIf(process.platform === "win32")(
  "呼び出し階層を準備し、元の項目で展開して未保存本文の呼び出し箇所を返す",
  async (context) => {
    const { root, service, session, request } = await fixture(context);
    const definition = "callee.go";
    await writeFile(join(session.cwd, definition), "func callee() {}");
    const source = "func caller() { callee() }";
    const { config } = await installServer(
      root,
      `
      const span = (start, end) => ({ start: { line: 0, character: start }, end: { line: 0, character: end } });
      const caller = {
        name: "caller", kind: 12, uri: pathToFileURL(path.join(process.cwd(), "example.go")).href,
        range: span(5, 11), selectionRange: span(5, 11), data: { token: [null, "round trip"] },
      };
      if (method === "textDocument/prepareCallHierarchy") {
        if (params.textDocument.uri !== caller.uri || params.position.character !== 5) throw Error("Unexpected prepare");
        answer(id, [caller]);
      }
      if (method === "callHierarchy/outgoingCalls") {
        if (JSON.stringify(params.item) !== JSON.stringify(caller)) throw Error("Missing original item");
        answer(id, [{
          to: {
            name: "callee", kind: 12, uri: pathToFileURL(path.join(process.cwd(), "callee.go")).href,
            range: span(0, 16), selectionRange: span(5, 11)
          }, fromRanges: [span(16, 22)]
        }]);
      }
      `,
      { capabilities: { ...usualCapabilities, callHierarchyProvider: true } },
    );
    const connection = await connect(service, session.id, config);
    const snapshot = { path, view: 1, version: 1, text: source };
    const query = async (selection: object) =>
      (await request(
        "languageServerCallHierarchy",
        session.id,
        connection,
        snapshot,
        selection,
        randomUUID(),
      )) as CallHierarchyResult;
    const prepared = await query({
      kind: "prepare",
      position: { line: 0, character: 5 },
    });
    assert.equal(prepared.kind, "calls");
    assert.equal(prepared.excluded, false);
    assert.equal(prepared.items.length, 1);
    const caller = prepared.items[0];
    expect(caller).toEqual({
      id: expect.any(String),
      key: expect.any(String),
      name: "caller",
      path,
      sites: [],
    });
    const result = await query({ kind: "outgoing", id: caller.id });
    expect(result).toEqual({
      kind: "calls",
      excluded: false,
      items: [
        {
          id: expect.any(String),
          key: expect.any(String),
          name: "callee",
          path: definition,
          sites: [
            {
              target: {
                path,
                version: createHash("sha256").update(source).digest("hex"),
                range: {
                  start: { line: 0, character: 16 },
                  end: { line: 0, character: 22 },
                },
              },
              text: source,
              previewRange: { start: 16, end: 22 },
            },
          ],
        },
      ],
    });
  },
);

const callHierarchyCapabilities = {
  capabilities: { ...usualCapabilities, callHierarchyProvider: {} },
};

const hierarchyItems = `
  const span = (start, end, line = 0) => ({start: {line, character: start}, end: {line, character: end}});
  const caller = {
    name: "caller", kind: 12, uri: pathToFileURL(path.join(process.cwd(), "example.go")).href,
    range: span(0, 16), selectionRange: span(5, 11),
  };
  const worker = {
    name: "worker", kind: 12, uri: pathToFileURL(path.join(process.cwd(), "worker.go")).href,
    range: span(0, 40), selectionRange: span(5, 11),
    data: { methodHandle: "preserve on every level" },
  };
  const incoming = { from: { ...worker, selectionRange: span(20, 26) }, fromRanges: [span(20, 26), span(30, 36)] };
`;

const callHierarchySnapshot = {
  path,
  view: 1,
  version: 1,
  text: "func caller() {}",
};
const callHierarchyPrepare = {
  kind: "prepare",
  position: { line: 0, character: 5 },
} as const;
const workerText = "func worker() { 😀; caller(); caller() }";

function hierarchyNodes(result: CallHierarchyResult) {
  assert.equal(result.kind, "calls");
  return result.items;
}

test.skipIf(process.platform === "win32")(
  "二段の呼び出し元と呼び出し箇所を返し、循環する項目を同じキーで識別する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    await writeFile(join(session.cwd, "worker.go"), workerText);
    const { config } = await installServer(
      root,
      `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [caller]);
      if (method === "callHierarchy/incomingCalls")
        answer(id, params.item.name === "caller" ? [{
          ...incoming, fromRanges: [...incoming.fromRanges, span(17, 18), span(0, 2, 100)],
        }] : [{ from: { ...caller, selectionRange: span(6, 8) }, fromRanges: [span(6, 8)] }]);
      if (method === "callHierarchy/outgoingCalls") {
        if (params.item.data.methodHandle !== worker.data.methodHandle) throw Error("Wrong expansion");
        answer(id, [{ to: caller, fromRanges: [span(20, 26)] }]);
      }
      `,
      callHierarchyCapabilities,
    );
    const connection = await connect(service, session.id, config);
    const query = (
      selection: Parameters<Service["api"]["languageServerCallHierarchy"]>[3],
    ) =>
      service.api.languageServerCallHierarchy(
        session.id,
        connection,
        callHierarchySnapshot,
        selection,
        randomUUID(),
      );
    const [caller] = hierarchyNodes(await query(callHierarchyPrepare));
    const result = await query({ kind: "incoming", id: caller.id });
    const [worker] = hierarchyNodes(result);
    assert.deepEqual(result, {
      kind: "calls",
      excluded: true,
      items: [
        {
          id: worker.id,
          key: worker.key,
          name: "worker",
          path: "worker.go",
          sites: [
            [20, 26],
            [30, 36],
          ].map(([start, end]) => ({
            target: {
              path: "worker.go",
              version: createHash("sha256").update(workerText).digest("hex"),
              range: {
                start: { line: 0, character: start },
                end: { line: 0, character: end },
              },
            },
            text: workerText,
            previewRange: { start, end },
          })),
        },
      ],
    });
    const [loop] = hierarchyNodes(
      await query({ kind: "incoming", id: worker.id }),
    );
    assert.equal(loop.key, caller.key);
    assert.notEqual(loop.id, caller.id);
    const [reverse] = hierarchyNodes(
      await query({ kind: "outgoing", id: worker.id }),
    );
    assert.equal(reverse.key, caller.key);
    assert.equal(reverse.sites[0]?.target.path, "worker.go");
  },
);

describe.skipIf(process.platform === "win32")(
  "呼び出し階層の展開と失効",
  () => {
    let expected: ReturnType<typeof hierarchyExpectations>;
    function hierarchyExpectations() {
      const [result] = quintLines(
        "specs/LanguageServer.qnt::LanguageServer",
        'hierarchyReceipts(checkHierarchy("none").seen)',
      );
      const stale = z.literal("stale");
      const [
        expanded,
        changedBeforeSend,
        searchedBeforeSend,
        cancelled,
        searchedWhileWaiting,
        changedWhileWaiting,
      ] = z
        .tuple([z.literal("calls"), stale, stale, stale, stale, stale])
        .parse(JSON.parse(result));
      return {
        expanded,
        changedBeforeSend,
        searchedBeforeSend,
        cancelled,
        searchedWhileWaiting,
        changedWhileWaiting,
      };
    }
    beforeAll(() => {
      expected = hierarchyExpectations();
    });
    test("閉じた親ファイルの変更で子の展開を拒否し、新しい同期版と探索に以前の候補を渡さない", async (context) => {
      const { root, service, session } = await fixture(context);
      const workerPath = join(session.cwd, "worker.go");
      await writeFile(workerPath, workerText);
      const { config } = await installServer(
        root,
        `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [caller]);
      if (method === "callHierarchy/outgoingCalls") {
        fs.writeFileSync(marker + "-wait", "waiting");
        const timer = setInterval(() => {
          if (!fs.existsSync(marker + "-reply")) return;
          clearInterval(timer);
          answer(id, []);
        }, 10);
      }
      if (method === "callHierarchy/incomingCalls") {
        fs.appendFileSync(marker, params.item.name + "\\n");
        answer(id, params.item.name === "caller" ? [incoming] : [{from: caller, fromRanges: [span(6, 8)]}]);
      }
      `,
        callHierarchyCapabilities,
      );
      const connection = await connect(service, session.id, config);
      const query = (
        selection: Parameters<Service["api"]["languageServerCallHierarchy"]>[3],
        snapshot = callHierarchySnapshot,
      ) =>
        service.api.languageServerCallHierarchy(
          session.id,
          connection,
          snapshot,
          selection,
          randomUUID(),
        );
      const [rootNode] = hierarchyNodes(await query(callHierarchyPrepare));
      const response = await query({ kind: "incoming", id: rootNode.id });
      assert.equal(response.kind, expected.expanded);
      const [parent] = hierarchyNodes(response);
      const [child] = hierarchyNodes(
        await query({ kind: "incoming", id: parent.id }),
      );
      const pending = query({ kind: "outgoing", id: child.id });
      await vi.waitFor(async () =>
        assert.equal(
          await readFile(join(root, "marker-wait"), "utf8"),
          "waiting",
        ),
      );
      await writeFile(workerPath, workerText.replace("😀", "⭐️"));
      await writeFile(join(root, "marker-reply"), "ready");
      assert.deepEqual(await pending, { kind: expected.changedWhileWaiting });
      assert.deepEqual(await query({ kind: "incoming", id: child.id }), {
        kind: expected.changedBeforeSend,
      });
      const [newRoot] = hierarchyNodes(await query(callHierarchyPrepare));
      assert.notEqual(newRoot.key, rootNode.key);
      assert.deepEqual(await query({ kind: "incoming", id: rootNode.id }), {
        kind: expected.searchedBeforeSend,
      });
      const next = {
        ...callHierarchySnapshot,
        version: 2,
        text: callHierarchySnapshot.text + "\n",
      };
      assert.equal(
        await service.api.languageServerSync(session.id, connection, next),
        "synced",
      );
      assert.deepEqual(
        await query({ kind: "incoming", id: newRoot.id }, next),
        {
          kind: "stale",
        },
      );
      assert.equal(
        await readFile(join(root, "marker"), "utf8"),
        "caller\nworker\n",
      );
    });

    test("要求の取消と探索の再実行が遅れて届いた呼び出し階層を無効にする", async (context) => {
      const { root, service, session } = await fixture(context);
      const { config } = await installServer(
        root,
        `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [caller]);
      if (method === "callHierarchy/outgoingCalls") {
        delayed = id;
        fs.writeFileSync(marker, String(id));
      }
      if (method === "$/cancelRequest" && params.id === delayed) {
        fs.appendFileSync(marker + "-cancel", String(delayed) + "\\n");
        answer(delayed, [{ to: caller, fromRanges: [span(6, 8)] }]);
      }
      `,
        callHierarchyCapabilities,
      );
      const connection = await connect(service, session.id, config);
      const query = (
        selection: Parameters<Service["api"]["languageServerCallHierarchy"]>[3],
        requestId = randomUUID(),
      ) =>
        service.api.languageServerCallHierarchy(
          session.id,
          connection,
          callHierarchySnapshot,
          selection,
          requestId,
        );
      const [caller] = hierarchyNodes(await query(callHierarchyPrepare));
      const token = randomUUID();
      const delayed = query({ kind: "outgoing", id: caller.id }, token);
      let firstRPC = "";
      await vi.waitFor(async () => {
        firstRPC = await readFile(join(root, "marker"), "utf8");
        assert.ok(firstRPC);
      });
      assert.deepEqual(
        await query({ kind: "outgoing", id: caller.id }, token),
        {
          kind: "failed",
        },
      );
      service.api.languageServerCancelQuery(session.id, connection, token);
      assert.deepEqual(await delayed, { kind: expected.cancelled });
      const second = query({ kind: "outgoing", id: caller.id });
      let secondRPC = "";
      await vi.waitFor(async () => {
        secondRPC = await readFile(join(root, "marker"), "utf8");
        assert.notEqual(secondRPC, firstRPC);
      });
      const release = deferred<void>();
      const locked = withWorktreeLock(session.cwd, () => release.promise);
      const refresh = query(callHierarchyPrepare);
      try {
        await vi.waitFor(async () =>
          assert.equal(
            await readFile(join(root, "marker-cancel"), "utf8"),
            firstRPC + "\n" + secondRPC + "\n",
          ),
        );
      } finally {
        release.resolve();
        await locked;
      }
      assert.deepEqual(await second, { kind: expected.searchedWhileWaiting });
      const [current] = hierarchyNodes(await refresh);
      assert.notEqual(current.key, caller.key);
    });
  },
);

test.skipIf(process.platform === "win32")(
  "呼び出し階層に未対応の言語サーバーへ要求を送らない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/prepareCallHierarchy") fs.writeFileSync(marker, method);
    `,
    );
    const connection = await connect(service, session.id, config);
    assert.deepEqual(
      await service.api.languageServerCallHierarchy(
        session.id,
        connection,
        callHierarchySnapshot,
        callHierarchyPrepare,
        randomUUID(),
      ),
      { kind: "unsupported" },
    );
    await assert.rejects(readFile(join(root, "marker")), { code: "ENOENT" });
  },
);

test.skipIf(process.platform === "win32")(
  "呼び出し階層は作業ツリー外とリンクを除き、結果と探索全体の保持量を制限する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    await writeFile(join(root, "outside.go"), workerText);
    await symlink(join(root, "outside.go"), join(session.cwd, "worker.go"));
    const { config } = await installServer(
      root,
      `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [caller]);
      if (method === "callHierarchy/incomingCalls") answer(id, [
        incoming,
        { ...incoming, from: { ...worker, uri: pathToFileURL(marker + "/../outside.go").href } },
        ...Array.from({length: 101}, (_, index) => ({
          from: { ...caller, name: "caller " + index, data: "a".repeat(10000) },
          fromRanges: [span(6, 8)],
        })),
      ]);
    `,
      callHierarchyCapabilities,
    );
    const connection = await connect(service, session.id, config);
    const query = (
      selection: Parameters<Service["api"]["languageServerCallHierarchy"]>[3],
    ) =>
      service.api.languageServerCallHierarchy(
        session.id,
        connection,
        callHierarchySnapshot,
        selection,
        randomUUID(),
      );
    const [caller] = hierarchyNodes(await query(callHierarchyPrepare));
    const expand = () => query({ kind: "incoming", id: caller.id });
    const first = await expand();
    const nodes = hierarchyNodes(first);
    assert.equal(nodes.length, 98);
    assert.ok(
      nodes.every(
        (node, index) => node.path === path && node.name === "caller " + index,
      ),
    );
    assert.equal("excluded" in first && first.excluded, true);
    for (let index = 0; index < 3; index++)
      assert.equal(hierarchyNodes(await expand()).length, 98);
    const truncated = await expand();
    assert.ok(hierarchyNodes(truncated).length < 98);
    assert.equal("excluded" in truncated && truncated.excluded, true);
    assert.deepEqual(await expand(), { kind: "limit" });
  },
);

test.skipIf(process.platform === "win32")(
  "同じ項目と呼び出し箇所をまとめ、異なる元データでの展開を保つ",
  async (context) => {
    const { root, service, session } = await fixture(context);
    await writeFile(join(session.cwd, "worker.go"), workerText);
    const { config } = await installServer(
      root,
      `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [caller, Object.fromEntries(Object.entries(caller).reverse())]);
      if (method === "callHierarchy/incomingCalls") answer(id, [
        { ...incoming, fromRanges: [span(20, 26), span(20, 26)] },
        incoming,
        { ...incoming, from: { ...incoming.from, data: { methodHandle: "alternate" } } },
      ]);
      if (method === "callHierarchy/outgoingCalls") {
        const handle = params.item.data.methodHandle;
        fs.appendFileSync(marker, handle + "\\n");
        answer(id, [{ to: { ...caller, name: handle }, fromRanges: [span(20, 26)] }]);
      }
    `,
      callHierarchyCapabilities,
    );
    const connection = await connect(service, session.id, config);
    const query = (
      selection: Parameters<Service["api"]["languageServerCallHierarchy"]>[3],
    ) =>
      service.api.languageServerCallHierarchy(
        session.id,
        connection,
        callHierarchySnapshot,
        selection,
        randomUUID(),
      );
    const prepared = hierarchyNodes(await query(callHierarchyPrepare));
    assert.equal(prepared.length, 1);
    const result = await query({ kind: "incoming", id: prepared[0].id });
    const items = hierarchyNodes(result);
    assert.equal("excluded" in result && result.excluded, false);
    assert.equal(items.length, 2);
    const [first, alternate] = items;
    assert.equal(first.key, alternate.key);
    assert.notEqual(first.id, alternate.id);
    assert.deepEqual(
      first.sites.map(({ target }) => target.range.start.character),
      [20, 30],
    );
    assert.deepEqual(alternate.sites, first.sites);
    for (const [item, name] of [
      [first, "preserve on every level"],
      [alternate, "alternate"],
    ] as const) {
      const [expanded] = hierarchyNodes(
        await query({ kind: "outgoing", id: item.id }),
      );
      assert.equal(expanded.name, name);
    }
    assert.equal(
      await readFile(join(root, "marker"), "utf8"),
      "preserve on every level\nalternate\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "長い複数行の呼び出しでは最初の行を抜粋し UTF-16 の強調範囲を返す",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const line =
      "  " +
      "x".repeat(80) +
      "😀" +
      "x".repeat(119) +
      "call(" +
      "x".repeat(120);
    const { config } = await installServer(
      root,
      `
      ${hierarchyItems}
      if (method === "textDocument/prepareCallHierarchy") answer(id, [{...caller, range:{start:{line:0,character:0},end:{line:1,character:8}}}]);
      if (method === "callHierarchy/outgoingCalls") answer(id, [{
        to: caller,
        fromRanges: [{start: {line: 0, character: 203}, end: {line: 1, character: 8}}],
      }]);
    `,
      callHierarchyCapabilities,
    );
    const connection = await connect(service, session.id, config);
    const snapshot = { ...callHierarchySnapshot, text: line + "\n  other)" };
    const [rootItem] = hierarchyNodes(
      await service.api.languageServerCallHierarchy(
        session.id,
        connection,
        snapshot,
        callHierarchyPrepare,
        randomUUID(),
      ),
    );
    const [expanded] = hierarchyNodes(
      await service.api.languageServerCallHierarchy(
        session.id,
        connection,
        snapshot,
        { kind: "outgoing", id: rootItem.id },
        randomUUID(),
      ),
    );
    const [site] = expanded.sites;
    assert.ok(site.previewRange);
    assert.equal(
      site.text,
      "…😀" + "x".repeat(119) + "call(" + "x".repeat(114) + "…",
    );
    assert.equal(
      site.text.slice(site.previewRange.start, site.previewRange.end),
      "call(" + "x".repeat(114),
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Java の定義を返した接続から依存クラスの本文を選んで取得する",
  async (context) => {
    const { root, session, service, request } = await fixture(context);
    const path = "Caller.java";
    const source = "class Caller { int value = lib.Library.answer(); }";
    const jdtUri =
      "jdt://contents/lib.jar/lib/Library.class?=project/%5Cdep%5Clib.jar";
    const dependency = "package lib;\npublic class Library {}\n";
    await writeFile(join(session.cwd, path), source);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/definition") answer(id, [
        { uri: ${JSON.stringify(jdtUri)}, range: { start: { line: 1, character: 13 }, end: { line: 1, character: 20 } } },
        { uri: ${JSON.stringify(jdtUri)}, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } },
      ]);
      if (method === "java/classFileContents") {
        if (params.uri !== ${JSON.stringify(jdtUri)}) throw Error("Unexpected class URI");
        fs.writeFileSync(marker, "requested");
        answer(id, ${JSON.stringify(dependency)});
      }
      `,
    );
    const connection = await connect(service, session.id, {
      ...config,
      language: "java",
      suffix: ".java",
    });
    const result = await request(
      "languageServerQuery",
      session.id,
      connection,
      { path, view: 1, version: 1, text: source },
      "definition",
      { line: 0, character: 39 },
    );
    const range = {
      start: { line: 1, character: 13 },
      end: { line: 1, character: 20 },
    };
    expect(result).toEqual({
      kind: "definition",
      excluded: false,
      targets: [],
      javaTargets: [
        { id: expect.any(String), label: "lib.jar/lib/Library.class", range },
        { id: expect.any(String), label: "lib.jar/lib/Library.class" },
      ],
    });
    assert.ok(result && typeof result === "object" && "javaTargets" in result);
    const [target, withoutPosition] = z
      .array(z.object({ id: z.uuid() }))
      .parse(result.javaTargets);
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });
    expect(
      await request(
        "languageServerJavaSource",
        session.id,
        connection,
        target!.id,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "source", text: dependency, range });
    expect(await readFile(config.args[0], "utf8")).toBe("requested");
    expect(
      await request(
        "languageServerJavaSource",
        session.id,
        connection,
        withoutPosition!.id,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "source", text: dependency });
  },
);

describe.skipIf(process.platform === "win32")("JDT LS の依存ソース照合", () => {
  let receipts: ["source", "stale"];
  beforeAll(() => {
    const [result] = quintLines(
      "specs/LanguageServer.qnt::LanguageServer",
      "javaSourceReceipts(checkJavaSource(false).seen)",
    );
    receipts = z
      .tuple([z.literal("source"), z.literal("stale")])
      .parse(JSON.parse(result));
  });

  test("JDT LS の候補を検索した作業ツリーと本文に限定し、別の場所を取得しない", async (context) => {
    const { root, repo, session, service, request } = await fixture(context);
    const other = await service.api.create(repo, "別の Java 作業");
    const [currentReceipt, staleReceipt] = receipts;
    const path = "Caller.java";
    const text = "class Caller { int value = lib.Library.answer(); }";
    for (const { cwd } of [session, other])
      await writeFile(join(cwd, path), text);
    const dependencyUri =
      "jdt://contents/lib.jar/lib/Library.java?=project/%5Cdep%5Clib.jar";
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/definition")
        answer(id, [
          { targetUri: ${JSON.stringify(dependencyUri)}, targetRange: range, targetSelectionRange: range },
          { targetUri: "https://example.test/Library.java", targetRange: range, targetSelectionRange: range },
        ]);
      if (method === "textDocument/references" || method === "textDocument/implementation")
        answer(id, [
          ...Array.from({ length: 101 }, () => ({ uri: ${JSON.stringify(dependencyUri)}, range })),
          { uri: pathToFileURL(path.join(process.cwd(), "Caller.java")).href, range },
        ]);
      if (method === "workspace/textDocumentContent") {
        if (params.uri !== ${JSON.stringify(dependencyUri)}) throw Error("Unexpected class URI");
        fs.writeFileSync(marker, "requested");
        if (fs.existsSync(marker + "-reject")) {
          send({ id, error: { code: -32603, message: "Source attachment failed" } });
          continue;
        }
        const reply = () => answer(id, { text: path.basename(process.cwd()) });
        if (fs.existsSync(marker + "-hold")) {
          const timer = setInterval(() => {
            if (!fs.existsSync(marker + "-release")) return;
            clearInterval(timer);
            reply();
          }, 10);
        } else reply();
      }
      `,
      {
        capabilities: {
          ...usualCapabilities,
          implementationProvider: true,
          workspace: { textDocumentContent: { schemes: ["jdt"] } },
        },
      },
    );
    const java = { ...config, language: "java", suffix: ".java" };
    const first = await connect(service, session.id, java);
    const second = await connect(service, other.id, java);
    const snapshot = { path, view: 1, version: 1, text };
    const query = (
      session: string,
      connection: string,
      feature = "definition",
      document = snapshot,
    ) =>
      request("languageServerQuery", session, connection, document, feature, {
        line: 0,
        character: 39,
      });
    const target = (reply: unknown) =>
      z
        .object({ javaTargets: z.tuple([z.object({ id: z.uuid() })]) })
        .parse(reply).javaTargets[0].id;
    const read = (
      session: string,
      connection: string,
      target: string,
      requestId = crypto.randomUUID(),
    ) =>
      request(
        "languageServerJavaSource",
        session,
        connection,
        target,
        requestId,
      );
    const definition = await query(session.id, first);
    assert.ok(
      definition && typeof definition === "object" && "excluded" in definition,
    );
    assert.equal(definition.excluded, true);
    const firstTarget = target(definition);
    const secondTarget = target(await query(other.id, second));
    assert.notEqual(firstTarget, secondTarget);
    assert.deepEqual(await read(session.id, second, firstTarget), {
      kind: "stale",
    });
    assert.deepEqual(await read(other.id, second, firstTarget), {
      kind: "stale",
    });
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });

    await writeFile(config.args[0] + "-reject", "");
    assert.deepEqual(await read(session.id, first, firstTarget), {
      kind: "failed",
    });
    assert.equal(
      service.api.languageServerStatus(session.id)?.state,
      "connected",
    );
    await rm(config.args[0] + "-reject");

    const range = {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 7 },
    };
    for (const [owner, connection, candidate] of [
      [session, first, firstTarget],
      [other, second, secondTarget],
    ] as const) {
      assert.deepEqual(await read(owner.id, connection, candidate), {
        kind: currentReceipt,
        text: owner.cwd.split("/").at(-1),
        range,
      });
    }
    for (const feature of ["references", "implementation"]) {
      assert.deepEqual(await query(session.id, first, feature), {
        kind: feature,
        targets: [{ path, range }],
        excluded: true,
      });
    }
    await rm(config.args[0]);
    await writeFile(config.args[0] + "-hold", "");
    const requestId = crypto.randomUUID();
    const pending = read(session.id, first, firstTarget, requestId);
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "requested"),
    );
    assert.deepEqual(await read(session.id, first, firstTarget, requestId), {
      kind: "failed",
    });
    const refreshedTarget = target(await query(session.id, first));
    await writeFile(config.args[0] + "-release", "");
    assert.deepEqual(await pending, { kind: staleReceipt });
    assert.deepEqual(await read(session.id, first, firstTarget), {
      kind: "stale",
    });

    await rm(join(session.cwd, path));
    assert.deepEqual(await read(session.id, first, refreshedTarget), {
      kind: "stale",
    });
    assert.equal(
      service.api.languageServerStatus(session.id)?.state,
      "connected",
    );
    await writeFile(join(session.cwd, path), text);
    assert.equal(
      await service.api.languageServerSync(session.id, first, {
        ...snapshot,
        version: 2,
        text: text + "\n// draft",
      }),
      "synced",
    );
    assert.deepEqual(await read(session.id, first, refreshedTarget), {
      kind: "stale",
    });
    service.api.languageServerClose(other.id, second, snapshot.view);
    assert.deepEqual(await read(other.id, second, secondTarget), {
      kind: "stale",
    });
    const nextView = { ...snapshot, view: 2 };
    const reopened = target(
      await query(other.id, second, "definition", nextView),
    );
    const movedWorktree = other.cwd + "-moved";
    await rename(other.cwd, movedWorktree);
    try {
      await mkdir(other.cwd);
      assert.deepEqual(await read(other.id, second, reopened), {
        kind: "stale",
      });
      expect(service.api.languageServerStatus(other.id)).toMatchObject({
        state: "failed",
        reason: "changed",
      });
    } finally {
      await rm(other.cwd, { recursive: true });
      await rename(movedWorktree, other.cwd);
    }
  });
});

test.skipIf(process.platform === "win32")(
  "Tailwind の起動承認は選んだ CSS に限り、リンクや承認後の差し替えを拒否する",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config } = await installServer(root, "");
    const css = join(session.cwd, "app.css");
    const tailwind = {
      ...config,
      tailwindStylesheet: "app.css",
      language: "typescriptreact",
      suffix: ".tsx",
    };
    const original = join(root, "outside.css");
    await writeFile(original, '@import "tailwindcss";');
    await symlink(original, css);
    await assert.rejects(
      service.api.languageServerPrepare(session.id, tailwind),
    );
    await rm(css);
    await writeFile(css, '@import "tailwindcss";');
    await assert.rejects(
      service.api.languageServerPrepare(session.id, {
        ...tailwind,
        tailwindStylesheet: "../outside.css",
      }),
    );
    await assert.rejects(
      service.api.languageServerPrepare(session.id, {
        ...tailwind,
        angularProject: ".",
      }),
    );
    const approval = await service.api.languageServerPrepare(
      session.id,
      tailwind,
    );
    await writeFile(css, "@theme { --color-new: red; }");
    const connection = await service.api.languageServerStart(
      session.id,
      approval.token,
    );
    assert.equal(connection.state, "failed");
    assert.equal(connection.reason, "changed");
  },
);

test.skipIf(process.platform === "win32")(
  "Tailwind の登録待ちに開いた HTML を再同期し、編集中のテーマ候補を取得する",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const path = "index.html";
    const saved = '<div class=""></div>';
    const text = '<div class="bg-worktree-m"></div>';
    await writeFile(join(session.cwd, path), saved);
    await writeFile(join(session.cwd, "app.css"), '@import "tailwindcss";');
    const { config } = await installServer(
      root,
      `
      if (method === "initialized") {
        send({ method: "@/tailwindCSS/projectDetails", params: {
          config: path.join(process.cwd(), "app.css"),
          tailwind: { version: "4.3.5", isDefaultVersion: false }
        } });
      }
      if (method === "textDocument/didOpen" && !document) {
        document = params.textDocument;
      } else if (method === "textDocument/didChange") {
        send({ id: "register", method: "client/registerCapability", params: { registrations: [] } });
      } else if (id === "register" && result === null) {
        fs.writeFileSync(marker + "-registration", "registered");
      } else if (method === "textDocument/didClose" && params.textDocument.uri === document.uri) {
        fs.writeFileSync(marker + "-closed", "closed");
      } else if (method === "textDocument/didOpen" && fs.existsSync(marker + "-closed") &&
                 fs.existsSync(marker + "-registration")) {
        send({ method: "@/tailwindCSS/projectInitialized" });
        fs.writeFileSync(marker, JSON.stringify(params.textDocument));
      }
      if (method === "@/tailwindCSS/getProject") answer(id, { version: "4.3.5" });
      if (method === "textDocument/completion") answer(id, [{
        label: "bg-worktree-mint",
        textEdit: {
          newText: "bg-worktree-mint",
          range: { start: { line: 0, character: 12 }, end: params.position }
        }
      }]);
      `,
    );
    const connection = await connect(service, session.id, {
      ...config,
      tailwindStylesheet: "app.css",
      language: "typescriptreact",
      suffix: ".tsx",
    });
    const initial = { path, view: 1, version: 1, text: saved };
    assert.equal(
      await service.api.languageServerSync(session.id, connection, initial),
      "synced",
    );
    const snapshot = { ...initial, version: 2, text };
    assert.equal(
      await service.api.languageServerSync(session.id, connection, snapshot),
      "synced",
    );
    await vi.waitFor(async () => {
      const opened: unknown = JSON.parse(
        await readFile(config.args[0], "utf8"),
      );
      assert.deepEqual(opened, {
        uri: pathToFileURL(join(session.cwd, path)).href,
        version: 2,
        languageId: "html",
        text,
      });
    });
    const completion = await service.api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "completion",
      { line: 0, character: text.indexOf('"></div>') },
    );
    assert.equal(completion.kind, "completion");
    assert.deepEqual(
      completion.items.map(({ label }) => label),
      ["bg-worktree-mint"],
    );
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
  },
);

test.for([
  ["同じ世代で再登録", "repeated"],
  ["初期化をやり直す前の登録", "replaced"],
] as const)(
  "Tailwind の文書を現在のプロジェクトで一度だけ開き直す（%s）",
  { skip: process.platform === "win32" },
  async ([, scenario], context) => {
    const { root, session, service } = await fixture(context);
    const path = "index.html";
    const text = '<div class="bg-"></div>';
    await writeFile(join(session.cwd, path), text);
    await writeFile(join(session.cwd, "app.css"), '@import "tailwindcss";');
    const { config } = await installServer(
      root,
      `
      if (method === "initialized") send(details);
      if (method === "textDocument/didOpen") {
        opens++;
        if (opens === 1) {
          if (scenario === "repeated") send(registration("previous"));
          else {
            fs.writeSync(1, [
              registration("previous"),
              { method: "@/tailwindCSS/projectsDestroyed" },
              details,
            ].map(frame).join(""));
          }
        } else if (scenario === "repeated" && opens === 2) {
          send(registration("current"));
        } else if (scenario === "replaced" && !currentRegistrationAnswered) {
          openedBeforeCurrentRegistration = true;
        }
      }
      if (id === "previous" && result === null && scenario === "replaced")
        send(registration("current"));
      if (id === "current" && result === null) {
        currentRegistrationAnswered = true;
        if (scenario === "repeated") ready();
      }
      if (method === "textDocument/didOpen" && scenario === "replaced" && currentRegistrationAnswered)
        ready();
      if (method === "@/tailwindCSS/getProject") {
        fs.writeFileSync(marker + "-opens", JSON.stringify({ opens, openedBeforeCurrentRegistration }));
        answer(id, { version: "4.3.5" });
      }
      if (method === "textDocument/completion") answer(id, []);
      `,
      undefined,
      false,
      `
      const scenario = ${JSON.stringify(scenario)};
      let opens = 0;
      let currentRegistrationAnswered = false;
      let openedBeforeCurrentRegistration = false;
      const details = { method: "@/tailwindCSS/projectDetails", params: {
        config: path.join(process.cwd(), "app.css"),
        tailwind: { version: "4.3.5", isDefaultVersion: false }
      } };
      const registration = (id) => ({ id, method: "client/registerCapability", params: { registrations: [] } });
      const ready = () => {
        send({ method: "@/tailwindCSS/projectInitialized" });
        fs.writeFileSync(marker, "ready");
      };
      `,
    );
    const connection = await connect(service, session.id, {
      ...config,
      tailwindStylesheet: "app.css",
      language: "typescriptreact",
      suffix: ".tsx",
    });
    const snapshot = { path, view: 1, version: 1, text };
    assert.equal(
      await service.api.languageServerSync(session.id, connection, snapshot),
      "synced",
    );
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "ready"),
    );
    assert.deepEqual(
      await service.api.languageServerQuery(
        session.id,
        connection,
        snapshot,
        "completion",
        {
          line: 0,
          character: text.indexOf('"></div>'),
        },
      ),
      { kind: "completion", items: [] },
    );
    assert.deepEqual(
      JSON.parse(await readFile(config.args[0] + "-opens", "utf8")),
      {
        opens: 2,
        openedBeforeCurrentRegistration: false,
      },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Tailwind の補完応答を待つ間に本文または入力 CSS が変わると古い候補を捨てる",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const file = "Card.tsx";
    const css = join(session.cwd, "app.css");
    const before = 'export const card = <div className="bg-"></div>;';
    const marker = join(root, "marker");
    await writeFile(join(session.cwd, file), before);
    await writeFile(css, '@import "tailwindcss";');
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") {
        send({ method: "@/tailwindCSS/projectDetails", params: {
          config: path.join(process.cwd(), "app.css"),
          tailwind: { version: "4.3.5", isDefaultVersion: false }
        } });
        send({ method: "@/tailwindCSS/projectInitialized" });
      }
      if (method === "@/tailwindCSS/getProject") answer(id, { version: "4.3.5" });
      if (method === "textDocument/completion") {
        fs.writeFileSync(marker, JSON.stringify(params.position));
        const timer = setInterval(() => {
          if (!fs.existsSync(marker + "-release")) return;
          clearInterval(timer);
          fs.unlinkSync(marker + "-release");
          answer(id, [{
            label: "bg-blue",
            textEdit: {
              newText: "bg-blue",
              range: { start: { line: 0, character: 36 }, end: params.position }
            }
          }]);
        }, 10);
      }
    `,
    );
    const connection = await connect(service, session.id, {
      ...config,
      tailwindStylesheet: "app.css",
      language: "typescriptreact",
      suffix: ".tsx",
    });
    const snapshot = { path: file, view: 1, version: 1, text: before };
    const position = { line: 0, character: before.indexOf('"></div>') };
    const query = (document: typeof snapshot) =>
      service.api.languageServerQuery(
        session.id,
        connection,
        document,
        "completion",
        position,
      );

    const oldText = query(snapshot);
    await vi.waitFor(() => readFile(marker, "utf8"));
    const edited = {
      ...snapshot,
      version: 2,
      text: before.replace("bg-", "pt-"),
    };
    assert.equal(
      await service.api.languageServerSync(session.id, connection, edited),
      "synced",
    );
    assert.deepEqual(await oldText, { kind: "stale" });
    await rm(marker);
    await writeFile(marker + "-release", "");
    await vi.waitFor(async () =>
      assert.rejects(readFile(marker + "-release"), { code: "ENOENT" }),
    );

    const oldCss = query(edited);
    await vi.waitFor(() => readFile(marker, "utf8"));
    await writeFile(css, "@theme { --color-new: red; }");
    await writeFile(marker + "-release", "");
    assert.deepEqual(await oldCss, { kind: "stale" });
    const status = service.api.languageServerStatus(session.id);
    assert.equal(status?.state, "failed");
    assert.equal(status.reason, "changed");
  },
);

describe.skipIf(process.platform === "win32")(
  "Tailwind のプロジェクト再照合",
  () => {
    let reloadedReceipt: "displayed" | "ignored";
    beforeAll(() => {
      const [receipt] = quintLines(
        "specs/LanguageServer.qnt::LanguageServer",
        'reloadedReceipt(check("none").seen)',
      );
      reloadedReceipt = z
        .enum(["displayed", "ignored"])
        .parse(JSON.parse(receipt));
    });

    for (const [scenario, phase, transition] of [
      ["別の CSS を通知", "@/tailwindCSS/getProject", "different"],
      ["内蔵テーマを通知", "@/tailwindCSS/getProject", "fallback"],
      ["プロジェクトをリセット", "@/tailwindCSS/getProject", "reset"],
      ["プロジェクトを破棄", "textDocument/completion", "destroyed"],
      ["プロジェクトを再読込", "textDocument/completion", "reloaded"],
    ] as const) {
      test(`Tailwind の応答待ちに${scenario}すると古い候補を破棄する`, async (context) => {
        const { root, session, service } = await fixture(context);
        const file = "Card.tsx";
        const prefix = 'export const card = <div className="bg-';
        const text = prefix + '" />;\n';
        await writeFile(join(session.cwd, file), text);
        await writeFile(join(session.cwd, "app.css"), '@import "tailwindcss";');
        const { config } = await installServer(
          root,
          `
      const phase = ${JSON.stringify(phase)};
      const transition = ${JSON.stringify(transition)};
      const updated = fs.existsSync(marker);
      if (method === "textDocument/didOpen") {
        send({ method: "@/tailwindCSS/projectDetails", params: {
          config: path.join(process.cwd(), "app.css"),
          tailwind: { version: "4.3.5", isDefaultVersion: false }
        } });
        send({ method: "@/tailwindCSS/projectInitialized" });
      }
      if (method === phase && !updated) {
        fs.writeFileSync(marker, "updated");
        if (transition === "reset") send({ method: "@/tailwindCSS/projectReset" });
        if (transition === "destroyed") send({ method: "@/tailwindCSS/projectsDestroyed" });
        if (transition === "reloaded") send({ method: "@/tailwindCSS/projectReloaded" });
        if (transition === "different" || transition === "fallback" || transition === "destroyed")
          send({ method: "@/tailwindCSS/projectDetails", params: {
            config: path.join(process.cwd(), transition === "different" ? "other.css" : "app.css"),
            tailwind: { version: "4.3.5", isDefaultVersion: transition === "fallback" }
          } });
        if (transition !== "reloaded") send({ method: "@/tailwindCSS/projectInitialized" });
      }
      if (method === "@/tailwindCSS/getProject") answer(id, { version: "4.3.5" });
      if (method === "textDocument/completion") {
        const label = updated ? "bg-new" : "bg-old";
        answer(id, [{ label, textEdit: {
          newText: label,
          range: {
            start: { line: 0, character: params.position.character - 3 },
            end: params.position,
          }
        } }]);
      }
    `,
        );
        const connection = await connect(service, session.id, {
          ...config,
          tailwindStylesheet: "app.css",
          language: "typescriptreact",
          suffix: ".tsx",
        });
        const query = () =>
          service.api.languageServerQuery(
            session.id,
            connection,
            { path: file, view: 1, version: 1, text },
            "completion",
            { line: 0, character: prefix.length },
          );
        const oldReply = await query();
        if (transition === "reloaded") {
          assert.equal(
            oldReply.kind === "completion" ? "displayed" : "ignored",
            reloadedReceipt,
          );
        }
        assert.deepEqual(oldReply, { kind: "stale" });
        const after = await query();
        if (transition === "different" || transition === "fallback") {
          assert.deepEqual(after, { kind: "failed" });
          const status = service.api.languageServerStatus(session.id);
          assert.equal(status?.state, "failed");
          assert.equal(status.reason, "tailwindProjectUnavailable");
        } else {
          assert.equal(after.kind, "completion");
          assert.deepEqual(
            after.items.map(({ label }) => label),
            ["bg-new"],
          );
        }
      });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "上限を超えた Tailwind の応答は停止理由を表示し、編集中の本文を書き換えない",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const file = "Card.tsx";
    const text = 'export const card = <div className="bg-" />;';
    await writeFile(join(session.cwd, file), text);
    await writeFile(join(session.cwd, "app.css"), '@import "tailwindcss";');
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") {
        send({ method: "@/tailwindCSS/projectDetails", params: {
          config: path.join(process.cwd(), "app.css"),
          tailwind: { version: "4.3.5", isDefaultVersion: false }
        } });
        send({ method: "@/tailwindCSS/projectInitialized" });
      }
      if (method === "@/tailwindCSS/getProject") answer(id, { version: "4.3.5" });
      if (method === "textDocument/completion")
        process.stdout.write("Content-Length: 8406517\\r\\n\\r\\n");
    `,
    );
    const connection = await connect(service, session.id, {
      ...config,
      tailwindStylesheet: "app.css",
      language: "typescriptreact",
      suffix: ".tsx",
    });
    const result = await service.api.languageServerQuery(
      session.id,
      connection,
      { path: file, view: 1, version: 1, text },
      "completion",
      { line: 0, character: 39 },
    );
    assert.deepEqual(result, { kind: "stale" });
    const status = service.api.languageServerStatus(session.id);
    assert.equal(status?.state, "failed");
    assert.equal(status.reason, "tailwindResponseTooLarge");
    assert.equal(await readFile(join(session.cwd, file), "utf8"), text);
  },
);

test.skipIf(process.platform === "win32")(
  "Angular のコンポーネントが使う HTML で未保存の式を補完する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    await mkdir(join(session.cwd, "client"));
    await writeFile(join(session.cwd, "client/package.json"), "{}");
    await writeFile(
      join(session.cwd, "client/widget.ts"),
      "export class Widget {}",
    );
    const template = "client/widget.html";
    await writeFile(join(session.cwd, template), "<p>{{ }}</p>");
    const { config } = await installServer(
      root,
      `
        if (method === "textDocument/didOpen") document = params.textDocument;
        if (method === "angular/getComponentsWithTemplateFile") {
          answer(id, [{ uri: pathToFileURL(path.join(process.cwd(), "widget.ts")).href, range }]);
        }
        if (method === "textDocument/didChange")
          document = { ...params.textDocument, languageId: document.languageId, text: params.contentChanges[0].text };
        if (method === "textDocument/completion")
          answer(id, document.languageId === "html" && document.text === "<p>{{ tot }}</p>"
            ? [{ label: "total", detail: "property", textEdit: { range: {
                start: { line: 0, character: 6 }, end: { line: 0, character: 9 },
              }, newText: "total" } }]
            : []);
      `,
      { capabilities: { textDocumentSync: 2, completionProvider: {} } },
    );
    const id = await connect(service, session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    });
    assert.deepEqual(
      await service.api.languageServerQuery(
        session.id,
        id,
        { path: template, text: "<p>{{ tot }}</p>", view: 1, version: 1 },
        "completion",
        { line: 0, character: 9 },
      ),
      {
        kind: "completion",
        items: [
          {
            label: "total",
            detail: "property",
            text: "total",
            range: {
              start: { line: 0, character: 6 },
              end: { line: 0, character: 9 },
            },
          },
        ],
      },
    );
    assert.equal(
      await readFile(join(session.cwd, template), "utf8"),
      "<p>{{ }}</p>",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Angular テンプレートの照合中に同じビューの別ファイルは同期せず、移動後に古い本文を送らない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    await writeFile(join(session.cwd, "widget.ts"), "export class Widget {}");
    await writeFile(join(session.cwd, "widget.html"), "<p>{{ }}</p>");
    const { config } = await installServer(
      root,
      String.raw`
      if (method === "textDocument/didOpen" || method === "textDocument/didClose")
        fs.appendFileSync(marker, JSON.stringify({ method, params }) + "\n");
      if (method === "angular/getComponentsWithTemplateFile") {
        delayed = id;
        fs.writeFileSync(marker + "-checking", "pending");
      }
      if (method === "$/cancelRequest" && params.id === delayed)
        answer(delayed, [{ uri: pathToFileURL(path.join(process.cwd(), "widget.ts")).href, range }]);
    `,
    );
    const id = await connect(service, session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: ".",
    });
    const api = service.api;
    const draft = {
      path: "widget.html",
      text: "<p>{{ secretDraft }}</p>",
      view: 1,
      version: 1,
    };
    const waiting = api.languageServerSync(session.id, id, draft);
    await vi.waitFor(async () =>
      assert.equal(
        await readFile(config.args[0] + "-checking", "utf8"),
        "pending",
      ),
    );
    const component = {
      path: "widget.ts",
      text: "export class Widget { renamed = true; }",
      view: 1,
      version: 1,
    };
    assert.equal(
      await api.languageServerSync(session.id, id, component),
      "stale",
    );
    assert.equal(
      await api.languageServerSync(session.id, id, { ...component, view: 2 }),
      "synced",
    );
    assert.equal(await waiting, "stale");
    await vi.waitFor(async () => {
      const notifications = (await readFile(config.args[0], "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        notifications.map(({ method, params }) => [
          method,
          params.textDocument.uri.split("/").at(-1),
          params.textDocument.languageId,
          params.textDocument.text,
        ]),
        [
          ["textDocument/didOpen", "widget.html", "html", ""],
          ["textDocument/didClose", "widget.html", undefined, undefined],
          ["textDocument/didOpen", "widget.ts", "typescript", component.text],
        ],
      );
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "Angular テンプレートの照合",
  () => {
    function templateReceipts() {
      return z
        .array(
          z.tuple([
            z.enum(["external", "plain", "foreign", "switched", "stopped"]),
            z.enum(["synced", "unsupported", "stale"]),
          ]),
        )
        .length(5)
        .parse(
          JSON.parse(
            quintLines(
              "specs/AngularTemplate.qnt::AngularTemplate",
              'receipts(check("none").seen)',
            ).join("\n"),
          ),
        );
    }
    let rows: ReturnType<typeof templateReceipts>;
    beforeAll(() => {
      rows = templateReceipts();
    });
    test("Quint のテンプレート照合を作業ツリーと標準入出力に再生する", async (context) => {
      const { root, service, session } = await fixture(context);
      await mkdir(join(session.cwd, "client", "separate"), { recursive: true });
      await writeFile(
        join(session.cwd, "client/widget.ts"),
        "export class Widget {}",
      );
      await writeFile(
        join(session.cwd, "client/separate/widget.ts"),
        "export class Other {}",
      );
      await writeFile(join(session.cwd, "client/separate/package.json"), "{}");
      await writeFile(
        join(session.cwd, "client/separate/widget.html"),
        "<p>{{ }}</p>",
      );
      for (const [scenario] of rows)
        await writeFile(
          join(session.cwd, "client", scenario + ".html"),
          "<p>{{ }}</p>",
        );
      const { config } = await installServer(
        root,
        String.raw`
      if (method === "textDocument/didOpen" || method === "textDocument/didClose")
        fs.appendFileSync(marker, JSON.stringify({ method, params }) + "\n");
      if (method === "angular/getComponentsWithTemplateFile") {
        const scenario = params.textDocument.uri.split("/").at(-1);
        const owner = scenario === "foreign.html" ? "separate/widget.ts" : "widget.ts";
        const result = scenario === "plain.html" ? null
          : [{ uri: pathToFileURL(path.join(process.cwd(), owner)).href, range }];
        if (scenario === "switched.html" || scenario === "stopped.html") {
          delayed = { id, result };
          fs.writeFileSync(marker + "-" + scenario, "received");
        } else answer(id, result);
      }
      if (method === "$/cancelRequest" && params.id === delayed?.id)
        answer(delayed.id, delayed.result);
    `,
      );
      const api = service.api;
      const connection = await connect(service, session.id, {
        ...config,
        language: "typescript",
        suffix: ".ts",
        angularProject: "client",
      });
      let view = 0;
      for (const [scenario, expected] of rows) {
        const snapshot = {
          path: `client/${scenario}.html`,
          text: "draft for " + scenario,
          view: ++view,
          version: 1,
        };
        const outcome = api.languageServerSync(
          session.id,
          connection,
          snapshot,
        );
        if (scenario === "switched" || scenario === "stopped") {
          await vi.waitFor(async () =>
            assert.equal(
              await readFile(config.args[0] + "-" + scenario + ".html", "utf8"),
              "received",
            ),
          );
          if (scenario === "switched") {
            assert.equal(
              await api.languageServerSync(session.id, connection, {
                path: "client/separate/widget.html",
                text: "other package draft",
                view: ++view,
                version: 1,
              }),
              "unsupported",
            );
          } else await api.languageServerStop(session.id, connection);
        }
        assert.equal(await outcome, expected, scenario);
      }
      const notifications = await readFile(config.args[0], "utf8");
      assert.match(notifications, /draft for external/);
      assert.doesNotMatch(
        notifications,
        /draft for (plain|foreign|switched|stopped)|other package draft|separate\/widget.html/,
      );
    });
  },
);

test.for(["照合中", "同期後"] as const)(
  "Angular HTML の使用元を%sに変更したら同じビューで下書きを送らない",
  { skip: process.platform === "win32" },
  async (when, context) => {
    const { root, service, session } = await fixture(context);
    const component = join(session.cwd, "widget.ts");
    await writeFile(
      component,
      '@Component({templateUrl: "./widget.html"}) export class Widget {}',
    );
    await writeFile(join(session.cwd, "widget.html"), "<p>saved</p>");
    const { config } = await installServer(
      root,
      String.raw`
      if (method === "textDocument/didOpen" || method === "textDocument/didChange")
        fs.appendFileSync(marker, JSON.stringify(params) + "\n");
      if (method === "angular/getComponentsWithTemplateFile") {
        const reply = () => answer(id, [{ uri: pathToFileURL(path.join(process.cwd(), "widget.ts")).href, range }]);
        if (process.argv[3] === "wait-owner") {
          fs.writeFileSync(marker + "-checking", "received");
          const timer = setInterval(() => {
            if (!fs.existsSync(marker + "-reply")) return;
            clearInterval(timer);
            reply();
          }, 10);
        } else reply();
      }
    `,
    );
    if (when === "照合中") config.args.push("wait-owner");
    const api = service.api;
    const connection = await connect(service, session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: ".",
    });
    const first = {
      path: "widget.html",
      text: "<p>first</p>",
      view: 1,
      version: 1,
    };
    const next = { ...first, version: 2, text: "<p>private draft</p>" };
    const initial = api.languageServerSync(
      session.id,
      connection,
      when === "照合中" ? next : first,
    );
    if (when === "照合中") {
      await vi.waitFor(async () =>
        assert.equal(
          await readFile(config.args[0] + "-checking", "utf8"),
          "received",
        ),
      );
    } else assert.equal(await initial, "synced");
    await writeFile(
      component,
      '@Component({templateUrl: "./replacement.html"}) export class Widget {}',
    );
    if (when === "照合中")
      await writeFile(config.args[0] + "-reply", "continue");
    assert.equal(
      await (when === "照合中"
        ? initial
        : api.languageServerSync(session.id, connection, next)),
      "unsupported",
    );
    assert.equal(await api.languageServerStop(session.id, connection), true);
    assert.doesNotMatch(
      await readFile(config.args[0], "utf8"),
      /private draft/,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Angular プロジェクトを確認後に差し替えると起動を拒否する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const project = join(session.cwd, "client");
    await mkdir(project);
    const { config } = await installServer(
      root,
      `
      if (method === "initialized") fs.writeFileSync(marker, "launched");
    `,
    );
    const api = service.api;
    const approved = await api.languageServerPrepare(session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    });
    assert.equal(approved.config.angularProject, "client");
    await rename(project, join(session.cwd, "previous-client"));
    await mkdir(project);
    const started = await api.languageServerStart(session.id, approved.token);
    assert.equal(started.state === "failed" && started.reason, "changed");
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });
  },
);

test.skipIf(process.platform === "win32")(
  "確認済み Angular の使用元が変わると同じ版の診断を無効にする",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const component = join(session.cwd, "widget.ts");
    await writeFile(component, "export class Widget {}");
    await writeFile(join(session.cwd, "widget.html"), "<p>saved</p>");
    const { config } = await installServer(
      root,
      `
      if (method === "angular/getComponentsWithTemplateFile")
        answer(id, [{ uri: pathToFileURL(path.join(process.cwd(), "widget.ts")).href, range }]);
      if (method === "textDocument/didOpen" && params.textDocument.text)
        send({ method: "textDocument/publishDiagnostics", params: {
          uri: params.textDocument.uri, version: params.textDocument.version,
          diagnostics: [{ range, message: "Template issue" }],
        } });
    `,
    );
    const api = service.api;
    const connection = await connect(service, session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: ".",
    });
    const snapshot = {
      path: "widget.html",
      text: "<p>draft</p>",
      view: 1,
      version: 1,
    };
    assert.equal(
      await api.languageServerSync(session.id, connection, snapshot),
      "synced",
    );
    const revision = await vi.waitFor(async () => {
      const diagnostics = await api.languageServerDiagnostics(
        session.id,
        connection,
        1,
        1,
        0,
      );
      assert.equal(diagnostics?.state.kind, "results");
      return diagnostics!.revision;
    });
    await writeFile(component, "export class DifferentWidget {}");
    const unavailable = await api.languageServerDiagnostics(
      session.id,
      connection,
      1,
      1,
      revision,
    );
    assert.equal(unavailable?.state.kind, "unsupported");
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        version: 2,
      }),
      "unsupported",
    );
  },
);

test.for(["html", "ts"] as const)(
  "Angular の参照を待つ間に別パッケージへ移った .%s の応答を捨てる",
  { skip: process.platform === "win32" },
  async (extension, context) => {
    const { root, service, session } = await fixture(context);
    await mkdir(join(session.cwd, "section"));
    await writeFile(join(session.cwd, "widget.ts"), "export class Widget {}");
    const snapshot = {
      path: "section/widget." + extension,
      text: extension === "html" ? "<p>draft</p>" : "export class Item {}",
      view: 1,
      version: 1,
    };
    await writeFile(join(session.cwd, snapshot.path), snapshot.text);
    const { config } = await installServer(
      root,
      `
      if (method === "angular/getComponentsWithTemplateFile")
        answer(id, [{ uri: pathToFileURL(path.join(process.cwd(), "widget.ts")).href, range }]);
      if (method === "textDocument/references") {
        fs.writeFileSync(marker, "received");
        const timer = setInterval(() => {
          if (!fs.existsSync(marker + "-reply")) return;
          clearInterval(timer);
          answer(id, [{ uri: params.textDocument.uri, range }]);
        }, 10);
      }
    `,
    );
    const api = service.api;
    const connection = await connect(service, session.id, {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: ".",
    });
    const references = api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "references",
      { line: 0, character: 0 },
    );
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "received"),
    );
    await writeFile(join(session.cwd, "section/package.json"), "{}");
    await writeFile(config.args[0] + "-reply", "continue");
    assert.deepEqual(await references, { kind: "unsupported" });
  },
);

test.skipIf(process.platform === "win32")(
  "接続は4件までに制限し、期限切れの確認を片付けてから再試行できる",
  async (context) => {
    const { root, repo, service, session } = await fixture(context);
    const { config } = await installServer(root, "");
    const api = service.api;
    const sessions = [session];
    for (const name of ["二件目", "三件目", "四件目", "五件目"]) {
      sessions.push(await api.create(repo, name));
    }
    const [first, second, third, fourth, fifth] = sessions.map(({ id }) => id);
    const ids = [first, second, third, fourth];
    const expired = await Promise.all(
      ids.map((id) => api.languageServerPrepare(id, config)),
    );
    await assert.rejects(
      api.languageServerPrepare(fifth, config),
      /Language server limit/,
    );
    try {
      vi.setSystemTime(Date.now() + 120_001);
      const gained = await api.languageServerPrepare(fifth, config);
      await assert.rejects(
        api.languageServerStart(first, expired[0].token),
        /Approval expired/,
      );
      const connected: string[] = [];
      for (const id of ids) connected.push(await connect(service, id, config));
      await assert.rejects(
        api.languageServerStart(fifth, gained.token),
        /Language server limit/,
      );
      assert.equal(api.languageServerStatus(fifth), undefined);
      assert.equal(await api.languageServerStop(first, connected[0]), true);
      await assert.rejects(
        api.languageServerStart(fifth, gained.token),
        /Approval expired/,
      );
      const fresh = await connect(service, fifth, config);
      assert.equal(api.languageServerStatus(fifth)?.id, fresh);
    } finally {
      vi.useRealTimers();
    }
  },
  15_000,
);

test.skipIf(process.platform === "win32")(
  "画面を再読込すると作業ツリーの読み取りを待つ接続確認を取り消す",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(root, "");
    const release = deferred<void>();
    const queued = withWorktreeLock(session.cwd, () => release.promise);
    const pending = service.api.languageServerPrepare(session.id, config);
    try {
      service.resetLanguageServers();
      release.resolve();
      await assert.rejects(pending, /Approval expired/);
    } finally {
      release.resolve();
      await queued;
    }
    const connection = await connect(service, session.id, config);
    assert.equal(service.api.languageServerStatus(session.id)?.id, connection);
  },
);

test.skipIf(process.platform === "win32")(
  "初期化中に実行ファイルが差し替わった場合は接続を公開しない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config, executable } = await installServer(
      root,
      'if (method === "initialized") fs.writeFileSync(marker, "initialized");',
      { capabilities: usualCapabilities },
      true,
    );
    const api = service.api;
    const review = await api.languageServerPrepare(session.id, config);
    const pending = api.languageServerStart(session.id, review.token);
    await vi.waitFor(async () =>
      assert.equal(
        await readFile(config.args[0] + "-initializing", "utf8"),
        "waiting",
      ),
    );
    await writeFile(executable, "\n// updated executable", { flag: "a" });
    await writeFile(config.args[0] + "-release", "");
    const result = await pending;
    assert.equal(result.state, "failed");
    assert.equal(result.reason, "changed");
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });
  },
);

test.skipIf(process.platform === "win32")(
  "接続後の作業ツリーと実行ファイルを照合し、差し替え後は本文と診断を扱わない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const api = service.api;
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") send({
        method: "textDocument/publishDiagnostics",
        params: { uri: params.textDocument.uri, version: params.textDocument.version, diagnostics: [{ range, message: "確認済みの診断" }] },
      });
    `,
    );
    const snapshot = { path, view: 1, version: 1, text: saved };
    const checked = await connect(service, session.id, config);
    const original = await mkdtemp(join(root, "original-"));
    await rename(session.cwd, join(original, "checkout"));
    try {
      await mkdir(session.cwd);
      const stale = api.languageServerStatus(session.id);
      assert.equal(stale?.state, "failed");
      assert.equal(stale.reason, "changed");
    } finally {
      await rm(session.cwd, { recursive: true, force: true });
      await rename(join(original, "checkout"), session.cwd);
      await api.languageServerStop(session.id, checked);
    }

    for (const action of ["sync", "diagnostics"] as const) {
      const connection = await connect(service, session.id, config);
      assert.equal(
        await api.languageServerSync(session.id, connection, snapshot),
        "synced",
      );
      await vi.waitFor(async () => {
        assert.equal(
          (await api.languageServerDiagnostics(session.id, connection, 1, 1, 0))
            ?.state.kind,
          "results",
        );
      });
      await writeFile(config.executable, "\n// updated executable", {
        flag: "a",
      });
      if (action === "sync") {
        assert.equal(
          await api.languageServerSync(session.id, connection, {
            ...snapshot,
            version: 2,
            text: "package draft\n",
          }),
          "failed",
        );
      } else {
        assert.equal(
          await api.languageServerDiagnostics(session.id, connection, 1, 1, 0),
          undefined,
        );
      }
      const stale = api.languageServerStatus(session.id);
      assert.equal(stale?.state, "failed");
      assert.equal(stale.reason, "changed");
      assert.equal(await api.languageServerStop(session.id, connection), true);
    }
  },
  15_000,
);

test.skipIf(process.platform === "win32")(
  "開くファイルを切り替えると以前の文書を閉じ、補完を現在の文書だけに返す",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") {
        fs.appendFileSync(marker, "open " + path.basename(new URL(params.textDocument.uri).pathname) + "\\n");
        send({method: "window/logMessage", params: {type: 3, message: "ready"}});
      }
      if (method === "textDocument/didClose") fs.appendFileSync(marker, "close " + path.basename(new URL(params.textDocument.uri).pathname) + "\\n");
      if (method === "textDocument/completion") answer(id, [{ label: "visible", insertText: "variable" }, { label: "snippet", insertTextFormat: 2 }]);
    `,
    );
    const api = service.api;
    const connection = await connect(service, session.id, config);
    const second = "next.go";
    await writeFile(join(session.cwd, second), "package next\n");
    const first = { path, view: 1, version: 2, text: saved };
    const next = { path: second, view: 2, version: 1, text: "package dirty\n" };
    assert.equal(
      await api.languageServerSync(session.id, connection, first),
      "synced",
    );
    assert.deepEqual(
      await api.languageServerQuery(
        session.id,
        connection,
        next,
        "completion",
        { line: 0, character: 0 },
        crypto.randomUUID(),
      ),
      {
        kind: "completion",
        items: [
          {
            label: "visible",
            text: "variable",
            detail: undefined,
            range: undefined,
          },
        ],
      },
    );
    assert.equal(
      await readFile(config.args[0], "utf8"),
      "open example.go\nclose example.go\nopen next.go\n",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, first),
      "stale",
    );
    assert.equal(
      await api.languageServerDiagnostics(session.id, connection, 2, 1, 0),
      undefined,
    );
    assert.deepEqual(
      await api.languageServerQuery(
        session.id,
        crypto.randomUUID(),
        next,
        "completion",
        { line: 0, character: 0 },
        crypto.randomUUID(),
      ),
      { kind: "stale" },
    );
    assert.equal(
      await readFile(join(session.cwd, second), "utf8"),
      "package next\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "閉じたファイルの移動先には保存版と行列を付け、本文上限を超える移動先を除く",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const closed = "closed.go";
    const omitted = "omitted.go";
    const source = "\uFEFF🌱abc\r\n" + " ".repeat(8 * 1024 * 1024 - 12);
    await writeFile(join(session.cwd, closed), source);
    await writeFile(join(session.cwd, omitted), "package big\n");
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/definition") answer(id, [
        { uri: pathToFileURL(path.join(process.cwd(), ${JSON.stringify(closed)})).href, range },
        { uri: pathToFileURL(path.join(process.cwd(), ${JSON.stringify(omitted)})).href, range },
        { uri: pathToFileURL(path.join(process.cwd(), ${JSON.stringify(closed)})).href,
          range: {start: {line: 0, character: 1}, end: {line: 0, character: 2}} },
      ]);
    `,
    );
    const api = service.api;
    const connection = await connect(service, session.id, config);
    const result = await api.languageServerQuery(
      session.id,
      connection,
      { path, view: 1, version: 1, text: saved },
      "definition",
      { line: 0, character: 0 },
    );
    assert.deepEqual(result, {
      kind: "definition",
      excluded: true,
      targets: [
        {
          path: closed,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 5 },
          },
          version: createHash("sha256").update(source).digest("hex"),
        },
      ],
    });
  },
  15_000,
);

test.skipIf(process.platform === "win32")(
  "保存通知は大きすぎる本文を送らず、同期後に実行ファイルが変わったときも送らない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didSave") fs.writeFileSync(marker, "saved");
    `,
    );
    const api = service.api;
    const connection = await connect(service, session.id, config);
    const snapshot = { path, view: 1, version: 1, text: saved };
    await writeFile(join(session.cwd, path), "a".repeat(1024 * 1024 + 4));
    assert.equal(
      await api.languageServerSaved(session.id, connection, snapshot),
      false,
    );
    assert.equal(api.languageServerStatus(session.id)?.state, "connected");
    await writeFile(join(session.cwd, path), saved);
    const saving = api.languageServerSaved(session.id, connection, snapshot);
    const replacement = withWorktreeLock(session.cwd, () =>
      writeFile(config.executable, "\n// updated executable", { flag: "a" }),
    );
    await replacement;
    assert.equal(await saving, false);
    const stale = api.languageServerStatus(session.id);
    assert.equal(stale?.state, "failed");
    assert.equal(stale.reason, "changed");
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });
  },
);

test.skipIf(process.platform === "win32")(
  "言語サーバーが対応しない位置形式と初期化応答の不正を区別し、次の接続を妨げない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    for (const [initialization, reason] of [
      [
        { capabilities: { textDocumentSync: 1, positionEncoding: "utf-8" } },
        "unsupported",
      ],
      [{ capabilities: { textDocumentSync: "full" } }, "protocol"],
    ] as const) {
      const { config } = await installServer(root, "", initialization);
      const approval = await service.api.languageServerPrepare(
        session.id,
        config,
      );
      const status = await service.api.languageServerStart(
        session.id,
        approval.token,
      );
      assert.equal(status.state, "failed");
      assert.equal(status.reason, reason);
      assert.deepEqual(service.api.languageServerStatus(session.id), status);
    }
    const { config } = await installServer(root, "");
    const id = await connect(service, session.id, config);
    assert.equal(service.api.languageServerStatus(session.id)?.id, id);
  },
);

test.skipIf(process.platform === "win32")(
  "同じ作業ツリーの確認は2分で失効し、新しい確認でだけ接続できる",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(root, "");
    const { languageServerPrepare, languageServerStart } = service.api;
    const approval = await languageServerPrepare(session.id, config);
    try {
      vi.setSystemTime(Date.now() + 120_001);
      const expired = await languageServerStart(session.id, approval.token);
      assert.equal(expired.state, "failed");
      assert.equal(expired.reason, "changed");
      const another = await languageServerPrepare(session.id, config);
      assert.notEqual(another.token, approval.token);
      assert.equal(
        (await languageServerStart(session.id, another.token)).state,
        "connected",
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "全体同期のサーバーには未保存の全文だけを渡し、通知設定と対象拡張子を守る",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      fs.appendFileSync(marker, JSON.stringify({method, params}) + "\\n");
      if (method === "textDocument/hover") answer(id, {contents: "新しい説明"});
    `,
      { capabilities: { textDocumentSync: 1, hoverProvider: true } },
    );
    const api = service.api;
    const connection = await connect(service, session.id, config);
    const snapshot = { path, view: 1, version: 1, text: "package 未保存\n" };
    assert.equal(
      await api.languageServerSync(session.id, connection, snapshot),
      "synced",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        text: "同じ版の別本文",
      }),
      "stale",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        path: "example.java",
        view: 2,
      }),
      "unsupported",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        path: "absent.go",
        view: 2,
      }),
      "failed",
    );
    const edited = { ...snapshot, version: 2, text: "package 次の版\n" };
    assert.equal(
      await api.languageServerSync(session.id, connection, edited),
      "synced",
    );
    assert.equal(
      await api.languageServerSaved(session.id, connection, edited),
      false,
    );
    assert.deepEqual(
      await api.languageServerQuery(
        session.id,
        connection,
        edited,
        "definition",
        { line: 0, character: 0 },
      ),
      { kind: "unsupported" },
    );
    assert.deepEqual(
      await api.languageServerQuery(session.id, connection, edited, "hover", {
        line: 2,
        character: 0,
      }),
      { kind: "stale" },
    );
    assert.deepEqual(
      await api.languageServerQuery(session.id, connection, edited, "hover", {
        line: 0,
        character: 0,
      }),
      { kind: "hover", text: "新しい説明" },
    );
    const received = (await readFile(config.args[0], "utf8"))
      .trimEnd()
      .split("\n")
      .map((entry) => JSON.parse(entry));
    assert.deepEqual(
      received.map((entry) => entry.method),
      [
        "initialized",
        "textDocument/didOpen",
        "textDocument/didChange",
        "textDocument/hover",
      ],
    );
    assert.deepEqual(received[2].params.contentChanges, [
      { text: edited.text },
    ]);
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
  },
);

test.skipIf(process.platform === "win32")(
  "未保存の本文を同期し、カーソル位置を送らずにファイル構造を取得する",
  async (context) => {
    const { root, service, session, request } = await fixture(context);
    const { config } = await installServer(
      root,
      `if (method === "textDocument/didOpen") document = params.textDocument;
       if (method === "textDocument/documentSymbol") {
         if (Object.keys(params).join() !== "textDocument" ||
             params.textDocument.uri !== document.uri ||
             !document.text.includes("type Wallet")) {
           send({ id, error: { code: -32602, message: "Unexpected document" } });
           return;
         }
         answer(id, [{
           name: "Wallet", kind: 23,
           range: { start: { line: 1, character: 0 }, end: { line: 3, character: 1 } },
           selectionRange: { start: { line: 1, character: 5 }, end: { line: 1, character: 11 } },
           children: [{
             name: "Total", kind: 8,
             range: { start: { line: 2, character: 1 }, end: { line: 2, character: 10 } },
             selectionRange: { start: { line: 2, character: 1 }, end: { line: 2, character: 6 } },
           }],
         }]);
       }`,
    );
    const connection = await connect(service, session.id, {
      ...config,
      args: [...config.args, "document-symbols"],
    });
    const response = await request(
      "languageServerDocumentSymbols",
      session.id,
      connection,
      {
        path,
        view: 1,
        version: 1,
        text: saved + "type Wallet struct {\n Total int\n}\n",
      },
    );
    assert.deepEqual(response, {
      kind: "documentSymbol",
      symbols: [
        {
          name: "Wallet",
          kind: 23,
          range: {
            start: { line: 1, character: 0 },
            end: { line: 3, character: 1 },
          },
          selectionRange: {
            start: { line: 1, character: 5 },
            end: { line: 1, character: 11 },
          },
          children: [
            {
              name: "Total",
              kind: 8,
              range: {
                start: { line: 2, character: 1 },
                end: { line: 2, character: 10 },
              },
              selectionRange: {
                start: { line: 2, character: 1 },
                end: { line: 2, character: 6 },
              },
              children: [],
            },
          ],
        },
      ],
    });
    assert.equal(
      JSON.parse(await readFile(config.args[0], "utf8"))
        .hierarchicalDocumentSymbolSupport,
      true,
    );
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
  },
);

test.skipIf(process.platform === "win32")(
  "期限付きの確認はセッションに結び付き、取り消し・実行ファイル変更・接続の再利用を拒否する",
  async (context) => {
    const { root, service, repo, session } = await fixture(context);
    const other = await service.api.create(repo, "別セッション");
    const { executable, config } = await installServer(root, "");
    const approval = await service.api.languageServerPrepare(
      session.id,
      config,
    );
    await assert.rejects(
      service.api.languageServerStart(other.id, approval.token),
      /Approval expired/,
    );
    service.api.languageServerCancelPrepare(session.id, approval.token);
    await assert.rejects(
      service.api.languageServerStart(session.id, approval.token),
      /Approval expired/,
    );
    const changed = await service.api.languageServerPrepare(session.id, config);
    await writeFile(executable, "\n// changed", { flag: "a" });
    const failed = await service.api.languageServerStart(
      session.id,
      changed.token,
    );
    assert.equal(failed.state, "failed");
    assert.equal(failed.state === "failed" && failed.reason, "changed");
    await assert.rejects(
      service.api.languageServerStart(session.id, changed.token),
      /Approval expired/,
    );
    const current = await connect(service, session.id, config);
    assert.equal(
      await service.api.languageServerStop(session.id, failed.id),
      false,
    );
    assert.equal(service.api.languageServerStatus(session.id)?.id, current);
    service.api.archive(session.id, true);
    await vi.waitFor(() =>
      assert.equal(service.api.languageServerStatus(session.id), undefined),
    );
  },
);

test.skipIf(process.platform === "win32")(
  "本文が変わった後は古い診断・ホバーを表示せず、サーバーからの編集要求を拒否する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (id === "edit" && result) fs.writeFileSync(marker + "-edit", String(result.applied));
      if (method === "textDocument/didOpen") {
        document = params.textDocument;
        send({ id: "edit", method: "workspace/applyEdit", params: {
          edit: { changes: { [document.uri]: [{ range, newText: "replaced" }] } },
        } });
        send({ method: "textDocument/publishDiagnostics", params: {
          uri: document.uri, version: document.version,
          diagnostics: [{ range, message: "最初の本文" }],
        } });
      }
      if (method === "textDocument/didChange") {
        const edit = params.contentChanges[0];
        fs.writeFileSync(marker + "-sync", JSON.stringify(edit));
        send({ method: "textDocument/publishDiagnostics", params: {
          uri: document.uri, version: document.version,
          diagnostics: [{ range, message: "古い診断" }],
        } });
        send({ method: "textDocument/publishDiagnostics", params: {
          uri: document.uri, version: params.textDocument.version,
          diagnostics: [{ range, severity: 2, message: "新しい診断" }],
        } });
        if (delayed) answer(delayed, { contents: "古いホバー" });
      }
      if (method === "textDocument/hover") {
        if (params.position.character === 0) {
          delayed = id;
          fs.writeFileSync(marker, "received");
        } else answer(id, { contents: { kind: "plaintext", value: "新しいホバー" } });
      }
    `,
    );
    const { api } = service;
    const connection = await connect(service, session.id, config);
    const first = {
      path,
      view: 1,
      version: 1,
      text: "package example\r\n// 😺\r\n",
    };
    const next = { ...first, version: 2, text: "package example\n// 変更後\n" };
    assert.equal(
      await api.languageServerSync(session.id, connection, first),
      "synced",
    );
    await vi.waitFor(async () => {
      assert.equal(await readFile(config.args[0] + "-edit", "utf8"), "false");
      const result = await api.languageServerDiagnostics(
        session.id,
        connection,
        1,
        1,
        0,
      );
      assert.equal(
        result?.state.kind === "results" && result.state.issues[0]?.message,
        "最初の本文",
      );
    });
    const delayed = api.languageServerQuery(
      session.id,
      connection,
      first,
      "hover",
      { line: 0, character: 0 },
    );
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "received"),
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, next),
      "synced",
    );
    assert.deepEqual(await delayed, { kind: "stale" });
    assert.equal(
      await api.languageServerDiagnostics(session.id, connection, 1, 1, 0),
      undefined,
    );
    await vi.waitFor(async () => {
      const result = await api.languageServerDiagnostics(
        session.id,
        connection,
        1,
        2,
        0,
      );
      assert.deepEqual(
        result?.state.kind === "results" &&
          result.state.issues.map((issue) => issue.message),
        ["新しい診断"],
      );
    });
    assert.deepEqual(
      JSON.parse(await readFile(config.args[0] + "-sync", "utf8")),
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 2, character: 0 },
        },
        text: next.text,
      },
    );
    assert.deepEqual(
      await api.languageServerQuery(session.id, connection, next, "hover", {
        line: 0,
        character: 1,
      }),
      { kind: "hover", text: "新しいホバー" },
    );
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
  },
);

test.skipIf(process.platform === "win32")(
  "別 URI とリンクの移動先を除き、閉じた文書や古い接続から本文を再送しない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") document = params.textDocument;
      if (method === "textDocument/definition") answer(id, [
        { uri: document.uri, range },
        { uri: "https://example.test/outside", range },
        { uri: pathToFileURL(path.join(process.cwd(), "external.go")).href, range },
        { uri: pathToFileURL(path.join(process.cwd(), ".git")).href, range },
        { uri: pathToFileURL(path.join(process.cwd(), "..", "another.go")).href, range },
      ]);
    `,
    );
    await symlink(join(root, "external.go"), join(session.cwd, "external.go"));
    await writeFile(join(root, "external.go"), saved);
    const { api } = service;
    const connection = await connect(service, session.id, config);
    const snapshot = { path, view: 1, version: 1, text: saved };
    const result = await api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "definition",
      { line: 0, character: 0 },
    );
    assert.deepEqual(result, {
      kind: "definition",
      excluded: true,
      targets: [
        {
          path,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 7 },
          },
        },
      ],
    });
    api.languageServerClose(session.id, connection, 1);
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        version: 2,
      }),
      "stale",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        view: 2,
        text: "あ".repeat(360_000),
      }),
      "limit",
    );
    assert.equal(
      await api.languageServerSync(session.id, connection, {
        ...snapshot,
        view: 3,
      }),
      "synced",
    );
    await api.languageServerStop(session.id, connection);
    const replacement = await connect(service, session.id, config);
    assert.equal(
      await api.languageServerSync(session.id, connection, snapshot),
      "stale",
    );
    assert.equal(
      await api.languageServerSync(session.id, replacement, snapshot),
      "synced",
    );
  },
);

describe.skipIf(process.platform === "win32")("Quint の応答判定の再生", () => {
  const replayTimeoutMs = 20_000;
  const operations = z.enum([
    "same",
    "edited",
    "switched",
    "reconnected",
    "replaced",
  ]);
  const receiptTable = z
    .array(z.tuple([operations, z.enum(["displayed", "ignored"])]))
    .length(operations.options.length)
    .refine(
      (rows) =>
        new Set(rows.map(([operation]) => operation)).size === rows.length,
      "各操作の応答判定が1件ずつ必要です",
    );
  let expectedReceipts: z.infer<typeof receiptTable>;

  beforeAll(() => {
    expectedReceipts = receiptTable.parse(
      JSON.parse(
        evaluateQuint(
          "specs/LanguageServer.qnt::LanguageServer",
          ['receipts(check("none").seen)'],
          replayTimeoutMs,
        ),
      ),
    );
  }, replayTimeoutMs);

  test.for(["hover", "documentSymbol"] as const)(
    "Quint の古い応答は編集・画面切り替え・再接続・worktree の差し替え後に反映されない（%s）",
    { timeout: replayTimeoutMs },
    async (feature, context) => {
      const { root, repo, service } = await fixture(context);
      const { config } = await installServer(
        root,
        `
      if (method === "textDocument/${feature}") {
        fs.writeFileSync(marker, "received");
        const wait = setInterval(() => {
          if (!fs.existsSync(marker + "-reply")) return;
          clearInterval(wait);
          answer(id, method === "textDocument/hover" ? { contents: "answer" } : []);
        }, 10);
      }
        `,
      );
      if (feature === "documentSymbol") config.args.push("document-symbols");
      const { api } = service;
      for (const [operation, expected] of expectedReceipts) {
        const session = await api.create(repo, operation);
        const connection = await connect(service, session.id, config);
        const snapshot = { path, version: 1, view: 1, text: saved };
        const receipt =
          feature === "hover"
            ? api.languageServerQuery(
                session.id,
                connection,
                snapshot,
                feature,
                {
                  line: 0,
                  character: 0,
                },
              )
            : api.languageServerDocumentSymbols(
                session.id,
                connection,
                snapshot,
              );
        await vi.waitFor(async () =>
          assert.equal(await readFile(config.args[0], "utf8"), "received"),
        );
        if (operation === "edited") {
          await api.languageServerSync(session.id, connection, {
            ...snapshot,
            version: 2,
            text: saved + "// newer\n",
          });
        }
        if (operation === "switched")
          api.languageServerClose(session.id, connection, 1);
        if (operation === "reconnected") {
          await api.languageServerStop(session.id, connection);
          await connect(service, session.id, config);
        }
        let original: string | undefined;
        if (operation === "replaced") {
          original = session.cwd + "-original";
          await rename(session.cwd, original);
          await mkdir(session.cwd);
        }
        try {
          await writeFile(config.args[0] + "-reply", "");
          const response = await receipt;
          assert.equal(
            response.kind === feature ? "displayed" : "ignored",
            expected,
            operation,
          );
          if (original) {
            const status = api.languageServerStatus(session.id);
            assert.ok(
              status?.state === "failed" && status.reason === "changed",
            );
          }
        } finally {
          const active = api.languageServerStatus(session.id);
          if (active) await api.languageServerStop(session.id, active.id);
          if (original) {
            await rm(session.cwd, { recursive: true });
            await rename(original, session.cwd);
          }
          await rm(config.args[0] + "-reply", { force: true });
          await rm(config.args[0], { force: true });
        }
      }
    },
  );
});

test.skipIf(process.platform === "win32")(
  "実際に保存された本文の版にだけ didSave を送って診断を更新する",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/didOpen") document = params.textDocument;
      if (method === "textDocument/didChange") document = params.textDocument;
      if (method === "textDocument/didSave") {
        fs.writeFileSync(marker, params.text);
        send({ method: "textDocument/publishDiagnostics", params: {
          uri: document.uri, version: document.version,
          diagnostics: [{ range, message: "保存済みの診断" }],
        } });
      }
    `,
    );
    const { api } = service;
    const connection = await connect(service, session.id, config);
    const current = {
      path,
      view: 1,
      version: 2,
      text: saved + "// 保存する版\n",
    };
    assert.equal(
      await api.languageServerSync(session.id, connection, current),
      "synced",
    );
    assert.equal(
      await api.languageServerSaved(session.id, connection, current),
      false,
    );
    await assert.rejects(readFile(config.args[0]), { code: "ENOENT" });
    await api.write(session.id, path, saved, current.text);
    assert.equal(
      await api.languageServerSaved(session.id, connection, {
        ...current,
        version: 1,
      }),
      false,
    );
    assert.equal(
      await api.languageServerSaved(session.id, connection, current),
      true,
    );
    assert.equal(
      await api.languageServerSaved(session.id, connection, current),
      false,
    );
    await vi.waitFor(async () => {
      assert.equal(await readFile(config.args[0], "utf8"), current.text);
      const result = await api.languageServerDiagnostics(
        session.id,
        connection,
        1,
        2,
        0,
      );
      assert.equal(
        result?.state.kind === "results" && result.state.issues[0]?.message,
        "保存済みの診断",
      );
    });
  },
);

test
  .skipIf(process.platform === "win32")
  .for(["definition", "implementation"] as const)(
  "%s の問い合わせ中に行を挿入した未開封ファイルには古い位置で移動しない",
  async (feature, context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/${feature}") {
        fs.writeFileSync(marker, "received");
        const wait = setInterval(() => {
          if (!fs.existsSync(marker + "-reply")) return;
          clearInterval(wait);
          answer(id, { range, uri: pathToFileURL(path.join(process.cwd(), "other.go")).href });
        }, 10);
      }
    `,
      { capabilities: { ...usualCapabilities, implementationProvider: true } },
    );
    const { api } = service;
    await writeFile(join(session.cwd, "other.go"), saved);
    const connection = await connect(service, session.id, config);
    const snapshot = { path, version: 1, view: 1, text: saved };
    const press = api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      feature,
      { line: 0, character: 0 },
    );
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "received"),
    );
    await writeFile(
      join(session.cwd, "other.go"),
      "// 前に追加した行\n" + saved,
    );
    await writeFile(config.args[0] + "-reply", "");
    assert.deepEqual(await press, {
      kind: feature,
      targets: [],
      excluded: true,
      changed: true,
    });
  },
);

test.skipIf(process.platform === "win32")(
  "停止を受け付けてから旧プロセスが終了するまで再接続を受け付けない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(root, "");
    config.args.push("slow-shutdown");
    const { api } = service;
    const connection = await connect(service, session.id, config);
    const stopped = api.languageServerStop(session.id, connection);
    assert.equal(api.languageServerStatus(session.id)?.state, "stopping");
    await assert.rejects(
      api.languageServerPrepare(session.id, config),
      /Stop the current/,
    );
    assert.equal(await stopped, true);
    const replacement = await connect(service, session.id, config);
    assert.equal(await api.languageServerStop(session.id, connection), false);
    assert.equal(api.languageServerStatus(session.id)?.id, replacement);
  },
);

test.skipIf(process.platform === "win32")(
  "同じ版の古いホバー8件を取り消すと現在の手動要求を処理できる",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/hover") {
        if (params.position.character === 0) fs.appendFileSync(marker, "H");
        else answer(id, { contents: "現在の照会" });
      }
      if (method === "$/cancelRequest") fs.appendFileSync(marker + "-cancel", "C");
    `,
    );
    const { api } = service;
    const connection = await connect(service, session.id, config);
    const snapshot = { path, version: 1, view: 1, text: saved };
    const requests = Array.from({ length: 8 }, () => crypto.randomUUID());
    const replies = requests.map((request) =>
      api.languageServerQuery(
        session.id,
        connection,
        snapshot,
        "hover",
        { line: 0, character: 0 },
        request,
      ),
    );
    await vi.waitFor(async () =>
      assert.equal(await readFile(config.args[0], "utf8"), "H".repeat(8)),
    );
    for (const rejected of [requests[0], crypto.randomUUID()]) {
      assert.deepEqual(
        await api.languageServerQuery(
          session.id,
          connection,
          snapshot,
          "hover",
          { line: 0, character: 0 },
          rejected,
        ),
        { kind: "failed" },
      );
    }
    requests.forEach((request) =>
      api.languageServerCancelQuery(session.id, connection, request),
    );
    assert.deepEqual(
      await Promise.all(replies),
      requests.map(() => ({ kind: "stale" })),
    );
    await vi.waitFor(async () =>
      assert.equal(
        await readFile(config.args[0] + "-cancel", "utf8"),
        "C".repeat(8),
      ),
    );
    const result = await api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "hover",
      { line: 0, character: 1 },
      crypto.randomUUID(),
    );
    assert.deepEqual(result, { kind: "hover", text: "現在の照会" });
  },
);

test.skipIf(process.platform === "win32")(
  "実装関係の問い合わせで作業先の候補だけを版と位置付きで返す",
  async (context) => {
    const { root, service, session, request } = await fixture(context);
    const implementation = "implementation.go";
    await writeFile(join(session.cwd, implementation), saved);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/implementation") {
        fs.writeFileSync(marker, JSON.stringify(params));
        const targetUri = pathToFileURL(path.join(process.cwd(), "implementation.go")).href;
        const outside = pathToFileURL(path.join(process.cwd(), "..", "outside.go")).href;
        const selection = { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } };
        answer(id, [
          { targetUri, targetRange: range, targetSelectionRange: selection },
          { targetUri: outside, targetRange: range, targetSelectionRange: selection },
        ]);
      }
    `,
      { capabilities: { ...usualCapabilities, implementationProvider: {} } },
    );
    config.args.push("implementation");
    const connection = await connect(service, session.id, config);
    assert.deepEqual(
      JSON.parse(await readFile(config.args[0] + "-initialize", "utf8")),
      { linkSupport: true },
    );
    const snapshot = { path, view: 1, version: 1, text: saved };
    const position = { line: 0, character: 2 };
    const result = await request(
      "languageServerQuery",
      session.id,
      connection,
      snapshot,
      "implementation",
      position,
    );
    assert.deepEqual(result, {
      kind: "implementation",
      excluded: true,
      targets: [
        {
          path: implementation,
          range: {
            start: { line: 0, character: 2 },
            end: { line: 0, character: 5 },
          },
          version: createHash("sha256").update(saved).digest("hex"),
        },
      ],
    });
    assert.deepEqual(JSON.parse(await readFile(config.args[0], "utf8")), {
      textDocument: { uri: pathToFileURL(join(session.cwd, path)).href },
      position,
    });
  },
);

async function vuePair(
  root: string,
  {
    commands = ["typescript.tsserverRequest"],
    primary,
    companion,
    primaryCapabilities = usualCapabilities,
    companionCapabilities = usualCapabilities,
  }: {
    commands?: string[];
    primary?: string;
    companion?: string;
    primaryCapabilities?: typeof usualCapabilities & {
      implementationProvider?: boolean;
    };
    companionCapabilities?: {
      textDocumentSync: number | typeof usualCapabilities.textDocumentSync;
      hoverProvider?: boolean;
      completionProvider?: Record<string, never>;
      implementationProvider?: boolean;
    };
  } = {},
) {
  const vue = await installServer(
    root,
    primary ??
      `
    if (method === "textDocument/completion") {
      delayed = id;
      const file = require("node:url").fileURLToPath(params.textDocument.uri);
      send({ method: "tsserver/request", params: [[1, "open", [file]]] });
      send({ method: "tsserver/request", params: [[2, "_vue:getComponentProps", [process.argv[3]]]] });
      send({ method: "tsserver/request", params: [[4, "_vue:getAutoImportSuggestions", [file, 0]]] });
      send({ method: "tsserver/request", params: [[3, "_vue:getComponentProps", [file]]] });
    }
    if (method === "tsserver/response") {
      fs.appendFileSync(marker, JSON.stringify(params) + "\\n");
      const [[request, label]] = params;
      if (request === 3 && label) answer(delayed, [{ label }]);
    }
    `,
    {
      serverInfo: { name: "@vue/language-server", version: "3.4.5" },
      capabilities: primaryCapabilities,
    },
  );
  const tsRoot = join(root, "ts");
  const plugin = join(tsRoot, "node_modules/@vue/typescript-plugin");
  await mkdir(plugin, { recursive: true });
  const pluginEntry = join(plugin, "index.js");
  const pluginManifest = join(plugin, "package.json");
  const tsserver = join(tsRoot, "typescript/lib/tsserver.js");
  const tsManifest = join(tsRoot, "typescript/package.json");
  const tsRuntime = join(tsRoot, "typescript/lib/_tsserver.js");
  await mkdir(join(tsRoot, "typescript/lib"), { recursive: true });
  await writeFile(tsserver, 'module.exports = require("./_tsserver.js");');
  await writeFile(tsRuntime, "");
  await writeFile(tsManifest, '{"name":"typescript","version":"5.9.3"}');
  await writeFile(
    pluginManifest,
    '{"name":"@vue/typescript-plugin","main":"index.js"}',
  );
  await writeFile(join(plugin, "alternative.js"), "module.exports = () => {};");
  await writeFile(pluginEntry, "module.exports = () => {};");
  const typescript = await installServer(
    tsRoot,
    companion ??
      `
    if (method === "textDocument/didOpen") document = params.textDocument;
    if (method === "textDocument/didChange") {
      document = params.textDocument;
      fs.writeFileSync(marker + "-change", JSON.stringify(params));
    }
    if (method === "textDocument/completion") answer(id, [{ label: "actions" }]);
    if (method === "workspace/executeCommand") {
      fs.appendFileSync(marker, JSON.stringify(params) + "\\n");
      const revision = document.version;
      const timer = setInterval(() => {
        if (fs.existsSync(marker + "-release")) {
          clearInterval(timer);
          answer(id, { body: "prop" + revision });
        }
      }, 10);
    }
    `,
    {
      capabilities: {
        ...companionCapabilities,
        executeCommandProvider: { commands },
      },
    },
    false,
    'fs.writeFileSync(marker + "-pid", String(process.pid));',
  );
  const config = {
    ...vue.config,
    language: "vue",
    suffix: ".vue",
    vueTypeScript: {
      executable: typescript.executable,
      args: [...typescript.config.args, "tsserver-options"],
      pluginLocation: tsRoot,
      tsserver,
    },
  };
  return {
    config,
    primaryMarker: vue.config.args[0],
    tsMarker: typescript.config.args[0],
    pluginEntry,
    pluginManifest,
    tsserver,
    tsManifest,
    tsRuntime,
  };
}

test.skipIf(process.platform === "win32")(
  "Vue の解析結果を受信してから転送するまでに文書が変われば、要求番号だけを返す",
  async (context) => {
    const { root, session } = await fixture(context);
    const { config } = await vuePair(root);
    const server = new VueTypeScript(
      session.cwd,
      config.vueTypeScript,
      () => {},
    );
    const file = join(session.cwd, "Page.vue");
    const controller = new AbortController();
    const reply = deferred<unknown>();
    const request = vi
      .spyOn(server.peer, "request")
      .mockReturnValueOnce(reply.promise);
    try {
      const responses: unknown[] = [];
      const pending = server.relay(
        [[7, "_vue:getComponentProps", [file]]],
        { uri: pathToFileURL(file).href, controller },
        (response) => responses.push(response),
      );
      assert.equal(request.mock.calls.length, 1);
      reply.resolve({ body: ["previousProp"] });
      controller.abort();
      await pending;
      assert.deepEqual(responses, [[7, null]]);
    } finally {
      request.mockRestore();
      await server.peer.stop(false);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "Vue の補助サーバーには現在の文書の解析だけを送り、編集後の古い応答を破棄する",
  async (context) => {
    const { root, repo, session, service } = await fixture(context);
    const { config, primaryMarker, tsMarker } = await vuePair(root);
    const api = service.api;
    const path = "Page.vue";
    const text = "<template>before</template>";
    await writeFile(join(session.cwd, path), text);
    const other = await api.create(repo, "別の作業ツリー");
    config.args.push(join(other.cwd, path));
    const approval = await api.languageServerPrepare(session.id, config);
    assert.deepEqual(approval.config.vueTypeScript, config.vueTypeScript);
    await assert.rejects(readFile(tsMarker + "-pid"), { code: "ENOENT" });
    const connection = await api.languageServerStart(
      session.id,
      approval.token,
    );
    assert.equal(connection.state, "connected", JSON.stringify(connection));
    const options = JSON.parse(await readFile(tsMarker + "-options", "utf8"));
    assert.equal(options.tsserver.path, config.vueTypeScript.tsserver);

    const snapshot = { path, view: 1, version: 1, text };
    const query = api.languageServerQuery(
      session.id,
      connection.id,
      snapshot,
      "completion",
      { line: 0, character: 10 },
    );
    await vi.waitFor(async () => {
      assert.ok(
        (await readFile(tsMarker, "utf8")).includes("_vue:getComponentProps"),
      );
    });
    const draft = text.replace("before", "after");
    assert.equal(
      await api.languageServerSync(session.id, connection.id, {
        ...snapshot,
        version: 2,
        text: draft,
      }),
      "synced",
    );
    assert.deepEqual(await query, { kind: "stale" });
    await writeFile(tsMarker + "-release", "");
    await vi.waitFor(async () => {
      const change = JSON.parse(await readFile(tsMarker + "-change", "utf8"));
      assert.equal(change.textDocument.version, 2);
      assert.equal(change.contentChanges[0].text, draft);
      assert.equal(change.contentChanges[0].range.end.character, text.length);
      const responses = (await readFile(primaryMarker, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(responses, [
        [[1, null]],
        [[2, null]],
        [[4, null]],
        [[3, null]],
      ]);
    });
    const commands = (await readFile(tsMarker, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(commands, [
      {
        command: "typescript.tsserverRequest",
        arguments: ["_vue:getComponentProps", [join(session.cwd, path)]],
      },
    ]);
    const current = await api.languageServerQuery(
      session.id,
      connection.id,
      { ...snapshot, version: 2, text: draft },
      "completion",
      { line: 0, character: 10 },
    );
    assert.equal(current.kind, "completion", JSON.stringify(current));
    assert.deepEqual(
      current.items.map(({ label }) => label),
      ["actions", "prop2"],
    );
    const pid = Number(await readFile(tsMarker + "-pid", "utf8"));
    assert.ok(pid > 0);
    assert.equal(await api.languageServerStop(session.id, connection.id), true);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);

test.skipIf(process.platform === "win32")(
  "Vue Language Server 3 には連携設定を求め、確認後に変わったプラグインでは起動しない",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const {
      config,
      tsMarker,
      pluginEntry,
      pluginManifest,
      tsserver,
      tsManifest,
      tsRuntime,
    } = await vuePair(root);
    const api = service.api;
    const { vueTypeScript: _companion, ...vueOnly } = config;
    const withoutCompanion = await api.languageServerPrepare(
      session.id,
      vueOnly,
    );
    const unsupported = await api.languageServerStart(
      session.id,
      withoutCompanion.token,
    );
    assert.equal(unsupported.state, "failed");
    assert.equal(unsupported.reason, "vueTypeScriptRequired");
    await api.languageServerStop(session.id, unsupported.id);

    const replacements = [
      [pluginEntry, "module.exports = () => ({ create() {} });"],
      [
        pluginManifest,
        '{"name":"@vue/typescript-plugin","main":"alternative.js"}',
      ],
      [tsRuntime, "// updated TypeScript server implementation"],
      [tsserver, "// updated tsserver"],
      [tsManifest, '{"name":"typescript","version":"5.9.4"}'],
    ];
    for (const [path, content] of replacements) {
      const approval = await api.languageServerPrepare(session.id, config);
      await writeFile(path, content);
      const rejected = await api.languageServerStart(
        session.id,
        approval.token,
      );
      assert.equal(rejected.state, "failed");
      assert.equal(rejected.reason, "changed");
      await assert.rejects(readFile(tsMarker + "-pid"), { code: "ENOENT" });
      await api.languageServerStop(session.id, rejected.id);
    }
    await writeFile(pluginManifest, " ".repeat(64 * 1024 + 1));
    await assert.rejects(
      api.languageServerPrepare(session.id, config),
      /language tool package manifest size or type/,
    );
    await assert.rejects(readFile(tsMarker + "-pid"), { code: "ENOENT" });
  },
);

test.skipIf(process.platform === "win32")(
  "Vue 連携用の TypeScript コマンドを提供しないサーバーは停止する",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config, tsMarker } = await vuePair(root, { commands: [] });
    const api = service.api;
    const approval = await api.languageServerPrepare(session.id, config);
    const connection = await api.languageServerStart(
      session.id,
      approval.token,
    );
    assert.equal(connection.state, "failed");
    assert.equal(connection.reason, "vueTypeScriptUnsupported");
    const pid = Number(await readFile(tsMarker + "-pid", "utf8"));
    assert.ok(pid > 0);
    await api.languageServerStop(session.id, connection.id);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);

test.skipIf(process.platform === "win32")(
  "補助 TypeScript サーバーが応答しない間も Vue の補完を使え、復旧後は補助候補が戻る",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config, tsMarker } = await vuePair(root, {
      primary: `
        if (method === "textDocument/didChange") document = params.textDocument;
        if (method === "textDocument/completion")
          answer(id, { items: document?.version === 3 ? [] : [{ label: "display-title" }] });
        if (method === "textDocument/hover") answer(id, null);
      `,
      companion: `
        if (method === "$/cancelRequest") fs.writeFileSync(marker + "-cancel", String(params.id));
        if (method === "textDocument/completion") {
          if (!fs.existsSync(marker + "-ready")) delayed = id;
          else if (document?.version === 3) setTimeout(() => answer(id, [{ label: "details" }]), 650);
          else answer(id, [{ label: "actions" }]);
        }
        if (method === "textDocument/didChange") {
          document = params.textDocument;
          if (delayed) answer(delayed, [{ label: "old-action" }]);
        }
        if (method === "textDocument/hover")
          setTimeout(() => answer(id, { contents: "型の説明" }), 650);
      `,
    });
    const path = "Page.vue";
    const text = "<template></template>";
    await writeFile(join(session.cwd, path), text);
    const connection = await connect(service, session.id, config);
    const snapshot = { path, view: 1, version: 1, text };
    const api = service.api;
    const complete = (version: number) =>
      api.languageServerQuery(
        session.id,
        connection,
        { ...snapshot, version },
        "completion",
        { line: 0, character: 8 },
      );
    let result: Awaited<ReturnType<typeof complete>> | undefined;
    const first = complete(1).then((reply) => {
      result = reply;
    });
    await vi.waitFor(() => assert.equal(result?.kind, "completion"), {
      timeout: 2_000,
    });
    await first;
    assert.deepEqual(result, {
      kind: "completion",
      items: [
        {
          label: "display-title",
          text: "display-title",
          detail: undefined,
          range: undefined,
        },
      ],
    });
    await vi.waitFor(async () =>
      assert.match(await readFile(tsMarker + "-cancel", "utf8"), /^\d+$/),
    );
    await writeFile(tsMarker + "-ready", "");
    const restored = await complete(2);
    assert.equal(restored.kind, "completion");
    assert.deepEqual(
      restored.items.map(({ label }) => label),
      ["actions", "display-title"],
    );
    const hover = await api.languageServerQuery(
      session.id,
      connection,
      { ...snapshot, version: 2 },
      "hover",
      { line: 0, character: 8 },
    );
    assert.deepEqual(hover, { kind: "hover", text: "型の説明" });
    const onlyTypeScript = await complete(3);
    assert.equal(onlyTypeScript.kind, "completion");
    assert.deepEqual(
      onlyTypeScript.items.map(({ label }) => label),
      ["details"],
    );
  },
);

test.skipIf(process.platform === "win32")(
  "全文同期の TypeScript サーバーに接続し、解析が空でも Vue の候補を表示する",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config, primaryMarker, tsMarker } = await vuePair(root, {
      primary: `
        if (method === "initialized") {
          send({ method: "tsserver/request", params: [[2]] });
          send({ method: "tsserver/request", params: [[10, "_vue:projectInfo", { file: "/outside/closed.vue" }]] });
        }
        if (method === "textDocument/completion") {
          delayed = id;
          const file = require("node:url").fileURLToPath(params.textDocument.uri);
          send({ method: "tsserver/request", params: [[11, "_vue:projectInfo", { file }]] });
        }
        if (method === "tsserver/response") {
          fs.appendFileSync(marker, JSON.stringify(params) + "\\n");
          const [[request, body]] = params;
          if (request === 11 && body === null) answer(delayed, [{ label: "v-if" }]);
        }
      `,
      companion: `
        if (method === "textDocument/didChange") fs.writeFileSync(marker + "-change", JSON.stringify(params));
        if (method === "textDocument/completion") fs.writeFileSync(marker + "-unexpected", "");
        if (method === "workspace/executeCommand") {
          fs.appendFileSync(marker, JSON.stringify(params) + "\\n");
          answer(id, {});
        }
      `,
      companionCapabilities: { textDocumentSync: 1 },
    });
    const path = "Page.vue";
    const text = "<template></template>";
    await writeFile(join(session.cwd, path), text);
    const api = service.api;
    const connection = await connect(service, session.id, config);
    await vi.waitFor(async () => {
      assert.match(await readFile(primaryMarker, "utf8"), /10,null/);
    });
    const snapshot = { path, view: 1, version: 1, text };
    assert.equal(
      await api.languageServerSync(session.id, connection, snapshot),
      "synced",
    );
    const draft = "<template><main /></template>";
    const result = await api.languageServerQuery(
      session.id,
      connection,
      { ...snapshot, version: 2, text: draft },
      "completion",
      { line: 0, character: 12 },
    );
    assert.equal(result.kind, "completion");
    assert.deepEqual(
      result.items.map(({ label }) => label),
      ["v-if"],
    );
    const change = JSON.parse(await readFile(tsMarker + "-change", "utf8"));
    assert.equal(change.textDocument.version, 2);
    assert.deepEqual(change.contentChanges, [{ text: draft }]);
    await assert.rejects(readFile(tsMarker + "-unexpected"), {
      code: "ENOENT",
    });
    const responses = (await readFile(primaryMarker, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(responses, [[[10, null]], [[11, null]]]);
    const forwarded = (await readFile(tsMarker, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(forwarded, [
      {
        command: "typescript.tsserverRequest",
        arguments: ["_vue:projectInfo", { file: join(session.cwd, path) }],
      },
    ]);
  },
);

test.skipIf(process.platform === "win32")(
  "Vue の設定で TypeScript 本体とプラグインの場所を直すと、確認して起動できる",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config, pluginManifest, tsMarker } = await vuePair(root);
    const api = service.api;
    const wrongEntry = join(root, "tsc.js");
    await writeFile(wrongEntry, "");
    const commaLocation = join(root, "tool,plugin");
    const missingPlugin = join(root, "no-plugin");
    await mkdir(commaLocation);
    await mkdir(missingPlugin);
    const invalid = [
      { tsserver: wrongEntry, message: /tsserver\.js/ },
      {
        pluginLocation: commaLocation,
        message: /plugin directory unavailable/,
      },
      {
        pluginLocation: pluginManifest,
        message: /plugin directory unavailable/,
      },
      { pluginLocation: missingPlugin, message: /plugin unavailable/ },
      { executable: missingPlugin, message: /File unavailable/ },
    ];
    for (const { message, ...override } of invalid) {
      await assert.rejects(
        api.languageServerPrepare(session.id, {
          ...config,
          vueTypeScript: { ...config.vueTypeScript, ...override },
        }),
        message,
      );
      await assert.rejects(readFile(tsMarker + "-pid"), { code: "ENOENT" });
    }
    const connection = await connect(service, session.id, config);
    assert.ok(Number(await readFile(tsMarker + "-pid", "utf8")) > 0);
    assert.equal(await api.languageServerStop(session.id, connection), true);
  },
);

test.skipIf(process.platform === "win32")(
  "Vue と Angular の併用設定を拒否し、停止後は同じセッションで接続を切り替えられる",
  async (context) => {
    const { root, session, service, request } = await fixture(context);
    const { config: vue, tsMarker } = await vuePair(root);
    const angularServerRoot = join(root, "angular-server");
    const angularCwd = join(session.cwd, "client");
    await mkdir(angularServerRoot);
    await mkdir(angularCwd);
    const { config } = await installServer(
      angularServerRoot,
      `
      if (method === "textDocument/didOpen")
        fs.appendFileSync(marker, JSON.stringify({ cwd: process.cwd(), ...params.textDocument }) + "\\n");
      `,
    );
    const angular = {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    };
    const vueSnapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template>Vue</template>",
    };
    const angularSnapshot = {
      path: "client/widget.ts",
      view: 2,
      version: 1,
      text: "export class Widget {}",
    };
    await writeFile(join(session.cwd, vueSnapshot.path), vueSnapshot.text);
    await writeFile(
      join(session.cwd, angularSnapshot.path),
      angularSnapshot.text,
    );
    const api = service.api;

    for (const mixed of [
      { ...angular, vueTypeScript: vue.vueTypeScript },
      { ...vue, angularProject: angular.angularProject },
    ]) {
      assert.throws(
        () => request("languageServerPrepare", session.id, mixed),
        /引数が不正です（languageServerPrepare）/,
      );
      assert.equal(api.languageServerStatus(session.id), undefined);
    }
    await assert.rejects(readFile(tsMarker + "-pid"), { code: "ENOENT" });

    const vueConnection = await connect(service, session.id, vue);
    assert.equal(
      api.languageServerStatus(session.id)?.config.angularProject,
      undefined,
    );
    assert.equal(
      await api.languageServerSync(session.id, vueConnection, vueSnapshot),
      "synced",
    );
    assert.equal(
      await api.languageServerSync(session.id, vueConnection, angularSnapshot),
      "unsupported",
    );
    await assert.rejects(
      api.languageServerPrepare(session.id, angular),
      /Stop the current language server first/,
    );
    const vuePid = Number(await readFile(tsMarker + "-pid", "utf8"));
    assert.ok(vuePid > 0);
    assert.equal(await api.languageServerStop(session.id, vueConnection), true);
    assert.throws(() => process.kill(vuePid, 0), { code: "ESRCH" });

    const angularConnection = await connect(service, session.id, angular);
    assert.notEqual(angularConnection, vueConnection);
    assert.equal(
      api.languageServerStatus(session.id)?.config.vueTypeScript,
      undefined,
    );
    assert.equal(
      await api.languageServerSync(session.id, vueConnection, vueSnapshot),
      "stale",
    );
    assert.equal(
      await api.languageServerSync(session.id, angularConnection, vueSnapshot),
      "unsupported",
    );
    assert.equal(
      await api.languageServerSync(
        session.id,
        angularConnection,
        angularSnapshot,
      ),
      "synced",
    );
    await vi.waitFor(async () => {
      const documents = (await readFile(config.args[0], "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(documents, [
        {
          cwd: angularCwd,
          uri: pathToFileURL(join(session.cwd, angularSnapshot.path)).href,
          version: 1,
          languageId: "typescript",
          text: angularSnapshot.text,
        },
      ]);
    });
  },
);

test.skipIf(process.platform === "win32")(
  "TypeScript が上限まで補完を返しても、Vue の props とスロットを候補に残す",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config } = await vuePair(root, {
      primary: `if (method === "textDocument/completion")
        answer(id, [{ label: "display-title" }, { label: "actions" }]);`,
      companion: `if (method === "textDocument/completion") {
        answer(id, Array.from({ length: 100 }, (_, index) => ({ label: "typescript" + index })));
      }`,
    });
    const snapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template></template>",
    };
    await writeFile(join(session.cwd, snapshot.path), snapshot.text);
    const connection = await connect(service, session.id, config);
    const completion = await service.api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "completion",
      { line: 0, character: 8 },
    );
    assert.equal(completion.kind, "completion");
    const labels = completion.items.map(({ label }) => label);
    assert.deepEqual(labels.slice(-2), ["display-title", "actions"]);
    assert.equal(labels[99], "typescript99");
    assert.equal(labels.length, 102);
  },
);

test.skipIf(process.platform === "win32")(
  "Vue と TypeScript の定義・参照を照合し、無効な位置を除き重複せず表示する",
  async (context) => {
    const { root, session, service } = await fixture(context);
    const { config } = await vuePair(root, {
      primary: `
        const location = (file) => ({ uri: pathToFileURL(path.join(process.cwd(), file)).href, range });
        if (method === "textDocument/definition") answer(id, [location("Child.vue")]);
        if (method === "textDocument/references") answer(id, [location("Page.vue"), location("Child.vue")]);
      `,
      companion: `
        const location = (file) => ({ uri: pathToFileURL(path.join(process.cwd(), file)).href, range });
        if (method === "textDocument/definition") answer(id, [location("Deleted.vue")]);
        if (method === "textDocument/references")
          answer(id, [location("Page.vue"), location("Other.vue"), location("Deleted.vue")]);
      `,
    });
    const snapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template></template>",
    };
    await Promise.all(
      [snapshot.path, "Child.vue", "Other.vue"].map((path) =>
        writeFile(join(session.cwd, path), snapshot.text),
      ),
    );
    const connection = await connect(service, session.id, config);
    for (const [feature, paths] of [
      ["definition", ["Child.vue"]],
      ["references", ["Page.vue", "Other.vue", "Child.vue"]],
    ] as const) {
      const result = await service.api.languageServerQuery(
        session.id,
        connection,
        snapshot,
        feature,
        { line: 0, character: 3 },
      );
      assert.equal(result.kind, feature);
      assert.deepEqual(
        result.targets.map(({ path }) => path),
        paths,
      );
      assert.equal(result.excluded, true);
    }
  },
);

test.for([
  { name: "補助だけが対応", primary: false, companion: true },
  { name: "両方が対応", primary: true, companion: true },
  { name: "両方とも未対応", primary: false, companion: false },
  {
    name: "補助だけが対応して応答に失敗",
    primary: false,
    companion: true,
    fail: true,
  },
])(
  "Vue と補助 TypeScript の実装検索で対応するサーバーにだけ要求を送る（$name）",
  { skip: process.platform === "win32" },
  async ({ primary, companion, fail }, context) => {
    const { root, session, service } = await fixture(context);
    const { config } = await vuePair(root, {
      primary: `
        if (method === "textDocument/implementation") {
          fs.writeFileSync(marker, "primary implementation request");
          const uri = pathToFileURL(path.join(process.cwd(), "implementation.ts")).href;
          answer(id, [{ uri, range }]);
        }
      `,
      companion: `
        if (method === "textDocument/implementation") {
          fs.writeFileSync(marker, "companion implementation request");
          const uri = pathToFileURL(path.join(process.cwd(), "implementation.ts")).href;
          if (${!!fail}) send({ id, error: { code: -32603, message: "Unavailable" } });
          else answer(id, [{ uri, range }]);
        }
      `,
      primaryCapabilities: {
        ...usualCapabilities,
        hoverProvider: false,
        implementationProvider: primary,
      },
      companionCapabilities: {
        ...usualCapabilities,
        implementationProvider: companion,
      },
    });
    const snapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template></template>",
    };
    const target = "implementation.ts";
    const targetSource = "export const value = 1;\n";
    await writeFile(join(session.cwd, snapshot.path), snapshot.text);
    await writeFile(join(session.cwd, target), targetSource);
    const connection = await connect(service, session.id, config);
    const status = service.api.languageServerStatus(session.id);
    assert.equal(status?.state, "connected");
    assert.equal(
      status.features.filter((feature) => feature === "implementation").length,
      primary || companion ? 1 : 0,
    );
    assert.equal(status.features.includes("hover"), false);
    assert.deepEqual(
      JSON.parse(
        await readFile(config.vueTypeScript.args[0] + "-initialize", "utf8"),
      ),
      { linkSupport: true },
    );
    const result = await service.api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "implementation",
      { line: 0, character: 3 },
    );
    if (!primary && !companion) {
      assert.deepEqual(result, { kind: "unsupported" });
    } else if (fail) {
      assert.deepEqual(result, { kind: "failed" });
    } else {
      assert.deepEqual(result, {
        kind: "implementation",
        excluded: false,
        targets: [
          {
            path: target,
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 7 },
            },
            version: createHash("sha256").update(targetSource).digest("hex"),
          },
        ],
      });
    }
    for (const [enabled, marker, message] of [
      [primary, config.args[0], "primary implementation request"],
      [
        companion,
        config.vueTypeScript.args[0],
        "companion implementation request",
      ],
    ] as const) {
      if (enabled) assert.equal(await readFile(marker, "utf8"), message);
      else await assert.rejects(readFile(marker, "utf8"), { code: "ENOENT" });
    }
  },
);

test.for([
  { primary: "null", companion: "empty", paths: [], incomplete: false },
  { primary: "error", companion: "null" },
  { primary: "empty", companion: "error" },
  { primary: "timeout", companion: "empty" },
  {
    primary: "error",
    companion: "locations",
    paths: ["companion.ts", "shared.ts"],
    incomplete: true,
  },
  {
    primary: "locations",
    companion: "error",
    paths: ["primary.ts", "shared.ts"],
    incomplete: true,
  },
  {
    primary: "locations",
    companion: "locations",
    paths: ["companion.ts", "shared.ts", "primary.ts"],
    incomplete: false,
  },
])(
  "Vue の両サーバーが返す実装候補を統合し、片方の失敗を区別する（$primary / $companion）",
  { skip: process.platform === "win32", timeout: 20_000 },
  async ({ primary, companion, paths, incomplete }, context) => {
    const { root, session, service } = await fixture(context);
    const source = "export const value = 1;\n";
    const snapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template></template>",
    };
    await Promise.all([
      writeFile(join(session.cwd, snapshot.path), snapshot.text),
      ...["primary.ts", "companion.ts", "shared.ts"].map((path) =>
        writeFile(join(session.cwd, path), source),
      ),
    ]);
    function serverResponse(mode: string, file: string, selectionEnd: number) {
      return `
        if (method === "textDocument/implementation") {
          const location = (name) => ({
            uri: pathToFileURL(path.join(process.cwd(), name)).href,
            range: { start: { line: 0, character: 2 }, end: { line: 0, character: ${selectionEnd} } },
          });
          switch (${JSON.stringify(mode)}) {
            case "null": answer(id, null); break;
            case "empty": answer(id, []); break;
            case "error": send({ id, error: { code: -32603, message: "Unavailable" } }); break;
            case "locations": answer(id, [location(${JSON.stringify(file)}), location("shared.ts")]); break;
          }
        }
      `;
    }
    const { config } = await vuePair(root, {
      primary: serverResponse(primary, "primary.ts", 8),
      companion: serverResponse(companion, "companion.ts", 7),
      primaryCapabilities: {
        ...usualCapabilities,
        implementationProvider: true,
      },
      companionCapabilities: {
        ...usualCapabilities,
        implementationProvider: true,
      },
    });
    const connection = await connect(service, session.id, config);
    const result = await service.api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "implementation",
      { line: 0, character: 3 },
    );
    if (!paths) {
      assert.deepEqual(result, { kind: "failed" });
      return;
    }
    assert.equal(result.kind, "implementation");
    assert.equal(result.excluded, incomplete);
    assert.deepEqual(
      result.targets.map(({ path }) => path),
      paths,
    );
    for (const target of result.targets) {
      assert.deepEqual(target.range.start, { line: 0, character: 2 });
      assert.equal(
        target.version,
        createHash("sha256").update(source).digest("hex"),
      );
    }
  },
);

test.for(["completion", "definition", "references", "hover"] as const)(
  "Vue の応答を表示できないとき TypeScript の結果を待つ（%s）",
  { skip: process.platform === "win32" },
  async (feature, context) => {
    const { root, session, service } = await fixture(context);
    const { config } = await vuePair(root, {
      primary: `
        if (method === "textDocument/completion" && id)
          answer(id, [{ label: "未 import", additionalTextEdits: [{ range, newText: "import Child" }] }]);
        if (method === "textDocument/definition" || method === "textDocument/references")
          answer(id, [{
            uri: params.textDocument.uri,
            range: {
              start: { line: 95, character: 0 },
              end: { line: 95, character: 3 },
            },
          }]);
        if (method === "textDocument/hover") answer(id, { contents: "" });
      `,
      companion: `
        if (method === "textDocument/completion" && id)
          setTimeout(() => answer(id, [{ label: "actions" }]), 650);
        if (method === "textDocument/definition" || method === "textDocument/references")
          setTimeout(() => answer(id, [{ uri: params.textDocument.uri, range }]), 650);
        if (method === "textDocument/hover")
          setTimeout(() => answer(id, { contents: "型の説明" }), 650);
      `,
    });
    const snapshot = {
      path: "Page.vue",
      view: 1,
      version: 1,
      text: "<template></template>",
    };
    await writeFile(join(session.cwd, snapshot.path), snapshot.text);
    const connection = await connect(service, session.id, config);
    const result = await service.api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      feature,
      { line: 0, character: 6 },
    );
    assert.equal(result.kind, feature);
    if (result.kind === "completion")
      assert.deepEqual(
        result.items.map(({ label }) => label),
        ["actions"],
      );
    else if (result.kind === "hover") assert.equal(result.text, "型の説明");
    else
      assert.deepEqual(result.targets, [
        {
          path: snapshot.path,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 7 },
          },
        },
      ]);
  },
);
