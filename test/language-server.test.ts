import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { test, vi, type TestContext } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { quintLines } from "../specs/quintCli.ts";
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
) {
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

test.skipIf(process.platform === "win32")(
  "Quint のテンプレート照合を作業ツリーと標準入出力に再生する",
  async (context) => {
    const rows = z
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
      const outcome = api.languageServerSync(session.id, connection, snapshot);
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
