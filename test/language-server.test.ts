import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { test, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { quintLines } from "../specs/quintCli.ts";
import { z } from "zod";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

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

async function installServer(root: string, body: string) {
  const executable = join(root, "language-server");
  await writeFile(
    executable,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const marker = process.argv[2];
let pending = Buffer.alloc(0);
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  const header = "Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n";
  process.stdout.write(header.slice(0, 7));
  process.stdout.write(header.slice(7) + body);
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
      const documentSymbols = process.argv[3] === "document-symbols";
      if (documentSymbols)
        fs.writeFileSync(marker, JSON.stringify(params.capabilities.textDocument.documentSymbol ?? {}));
      answer(id, { capabilities: {
        textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
        hoverProvider: true, definitionProvider: true, referencesProvider: true,
        completionProvider: {},
        ...(documentSymbols && { documentSymbolProvider: { label: "Declarations" } }),
      } });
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

test.for(["hover", "documentSymbol"] as const)(
  "Quint の古い応答は編集・画面切り替え・再接続・worktree の差し替え後に反映されない（%s）",
  { skip: process.platform === "win32", timeout: 20_000 },
  async (feature, context) => {
    const rows = z
      .array(
        z.tuple([
          z.enum(["same", "edited", "switched", "reconnected", "replaced"]),
          z.enum(["displayed", "ignored"]),
        ]),
      )
      .length(5)
      .parse(
        JSON.parse(
          quintLines(
            "specs/LanguageServer.qnt::LanguageServer",
            'receipts(check("none").seen)',
          ).join("\n"),
        ),
      );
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
    for (const [operation, expected] of rows) {
      const session = await api.create(repo, operation);
      const connection = await connect(service, session.id, config);
      const snapshot = { path, version: 1, view: 1, text: saved };
      const receipt =
        feature === "hover"
          ? api.languageServerQuery(session.id, connection, snapshot, feature, {
              line: 0,
              character: 0,
            })
          : api.languageServerDocumentSymbols(session.id, connection, snapshot);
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
          assert.ok(status?.state === "failed" && status.reason === "changed");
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

test.skipIf(process.platform === "win32")(
  "問い合わせ中に行を挿入した未開封ファイルには古い位置で移動しない",
  async (context) => {
    const { root, service, session } = await fixture(context);
    const { config } = await installServer(
      root,
      `
      if (method === "textDocument/definition") {
        fs.writeFileSync(marker, "received");
        const wait = setInterval(() => {
          if (!fs.existsSync(marker + "-reply")) return;
          clearInterval(wait);
          answer(id, { range, uri: pathToFileURL(path.join(process.cwd(), "other.go")).href });
        }, 10);
      }
    `,
    );
    const { api } = service;
    await writeFile(join(session.cwd, "other.go"), saved);
    const connection = await connect(service, session.id, config);
    const snapshot = { path, version: 1, view: 1, text: saved };
    const press = api.languageServerQuery(
      session.id,
      connection,
      snapshot,
      "definition",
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
      kind: "definition",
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
