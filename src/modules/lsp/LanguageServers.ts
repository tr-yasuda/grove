import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { basename, join } from "node:path";
import type { Store } from "../../store.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text as editorText } from "../git/validation.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { fileTextVersion } from "../editor/location.ts";
import {
  LANGUAGE_SERVER_BUFFER_BYTES,
  languageServerConfiguration,
  languageServerSnapshot,
  type CallHierarchyQuery,
  type CallHierarchyResult,
  type ConnectionStatus,
  type Feature,
  type JavaDefinition,
  type JavaSourceResult,
  type Range,
  type LanguageResult,
  type LanguageServerConfig,
  type Position,
  type Snapshot,
} from "./contracts.ts";
import {
  checkoutIdentity,
  prepareApproval,
  verifyApproval,
  verifyCheckout,
  verifyExecutable,
  verifyLanguageServerProject,
  type Approval,
} from "./ownership.ts";
import {
  capabilities,
  completions,
  comparePositions,
  hoverText,
  locations,
  published,
  validPosition,
  alignedRange,
  type DiagnosticState,
} from "./responses.ts";
import {
  documentSymbolKinds,
  parseDocumentSymbols,
} from "./documentSymbols.ts";
import { RpcFailure, StdioLanguageServer } from "./transport.ts";
import { CallHierarchySearch } from "./callHierarchy.ts";
import { tailwindClientReply } from "./tailwindClientReply.ts";
import {
  activeTailwindV4Project,
  TailwindReadiness,
} from "./tailwindReadiness.ts";
import { requiresVueTypeScript, VueTypeScript } from "./vueTypeScript.ts";
import {
  angularTemplateOwner,
  angularDocumentInScope,
  inAngularProject,
  type AngularTemplateOwner,
} from "./angularProject.ts";
import { languageForDocument } from "./documentLanguage.ts";
import {
  classSource,
  classSourceMethod,
  jdtContentsLabel,
  type ClassSourceMethod,
} from "./javaSource.ts";

import {
  JavaProjectBuild,
  supportsJavaProjectBuild,
  type JavaBuildPlan,
} from "./JavaProjectBuild.ts";

const MAX_CONNECTIONS = 4;
const MAX_EDITOR_QUERIES = 8;
const COMPLETION_INVOKED = 1;
const MAX_LOCATION_SOURCE_BYTES = 8 * 1024 * 1024;
type EditorQuery =
  | { feature: Feature; position: Position }
  | { feature: "documentSymbol" };
type FailureReason = Extract<ConnectionStatus, { state: "failed" }>["reason"];
type JavaDefinitionSearch = {
  method: ClassSourceMethod;
  candidates: Map<string, { uri: string; range?: Range }>;
};
type Document = Snapshot & {
  uri: string;
  languageId: string;
  lspVersion: number;
  saved?: boolean;
  angularOwner?: AngularTemplateOwner;
  lines: string[];
  controller: AbortController;
  javaDefinitionSearch?: JavaDefinitionSearch;
  callHierarchy?: CallHierarchySearch;
  diagnostics?: { revision: number; state: NonNullable<DiagnosticState> };
};
type AngularTemplateProbe = {
  view: number;
  uri: string;
  controller: AbortController;
  completion: Promise<void>;
  outcome?: AngularTemplateOwner | "unsupported" | "failed";
};
type Run = {
  status: ConnectionStatus;
  approval: Approval;
  peer?: StdioLanguageServer;
  vue?: VueTypeScript;
  javaBuild?: JavaProjectBuild;
  tailwind?: TailwindReadiness;
  classSourceMethod?: ClassSourceMethod;
  implementationProviders: { primary: boolean; companion: boolean };
  draining?: Promise<void>;
  stop?: Promise<boolean>;
  sync?: 1 | 2;
  save?: { includeText: boolean };
  document?: Document;
  angularTemplate?: AngularTemplateProbe;
  unavailableAngularView?: number;
  view: number;
  closedView: number;
  lspVersion: number;
  diagnosticRevision: number;
  requests: Map<string, AbortController>;
  callHierarchyPrepare: number;
};

function obsoleteSnapshot(run: Run, { view, path, version }: Snapshot) {
  const previous = run.document;
  return (
    view <= run.closedView ||
    view < run.view ||
    (previous?.view === view &&
      (previous.path !== path || previous.version > version))
  );
}

export class LanguageServers {
  private readonly approvals = new Map<string, Approval>();
  private readonly preparing = new Map<string, string>();
  private readonly runs = new Map<string, Run>();
  private readonly stopping = new Set<Promise<void>>();
  private readonly javaOutputs = new Map<
    string,
    {
      checkout: string;
      versions: Map<string, string>;
    }
  >();
  private closing = false;

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    languageServerPrepare: (id: string, config: LanguageServerConfig) =>
      this.prepare(id, config),
    languageServerCancelPrepare: (id: string, token: string) => {
      if (this.approvals.get(id)?.token === token) this.approvals.delete(id);
    },
    languageServerStart: (id: string, token: string) => this.start(id, token),
    languageServerStatus: (id: string) => this.status(id),
    languageServerStop: (id: string, connection: string) =>
      this.stop(id, connection),
    languageServerSync: (id: string, connection: string, snapshot: Snapshot) =>
      this.sync(id, connection, snapshot),
    languageServerSaved: (id: string, connection: string, snapshot: Snapshot) =>
      this.saved(id, connection, snapshot),
    languageServerClose: (id: string, connection: string, view: number) =>
      this.closeView(id, connection, view),
    languageServerDiagnostics: (
      id: string,
      connection: string,
      view: number,
      version: number,
      known: number,
    ) => this.diagnostics(id, connection, view, version, known),
    languageServerQuery: (
      id: string,
      connection: string,
      snapshot: Snapshot,
      feature: Feature,
      position: Position,
      request?: string,
    ) =>
      this.editorQuery(
        id,
        connection,
        snapshot,
        { feature, position },
        request,
      ),
    languageServerCallHierarchy: (
      id: string,
      connection: string,
      snapshot: Snapshot,
      query: CallHierarchyQuery,
      request: string,
    ) => this.callHierarchy(id, connection, snapshot, query, request),
    languageServerDocumentSymbols: (
      id: string,
      connection: string,
      snapshot: Snapshot,
      request?: string,
    ) =>
      this.editorQuery(
        id,
        connection,
        snapshot,
        { feature: "documentSymbol" },
        request,
      ),
    languageServerJavaSource: (
      id: string,
      connection: string,
      target: string,
      request: string,
    ) => this.javaSource(id, connection, target, request),
    languageServerPrepareJavaBuild: (
      id: string,
      connection: string,
      snapshot: Snapshot,
    ) => this.prepareJavaBuild(id, connection, snapshot),
    languageServerStartJavaBuild: (
      id: string,
      connection: string,
      token: string,
    ) =>
      this.connected(id, connection)?.run.javaBuild?.start(token) ?? {
        kind: "stale" as const,
      },
    languageServerCancelJavaBuild: (
      id: string,
      connection: string,
      token: string,
    ) => this.connected(id, connection)?.run.javaBuild?.cancel(token),
    languageServerCancelQuery: (
      id: string,
      connection: string,
      request: string,
    ) => {
      this.connected(id, connection)?.run.requests.get(request)?.abort();
    },
  };

  retire(id: string) {
    this.javaOutputs.delete(id);
    this.approvals.delete(id);
    this.preparing.delete(id);
    const run = this.runs.get(id);
    if (run) void this.stop(id, run.status.id);
  }

  reset() {
    this.javaOutputs.clear();
    this.approvals.clear();
    this.preparing.clear();
    for (const id of this.runs.keys()) this.retire(id);
  }

  async shutdown() {
    this.closing = true;
    this.reset();
    await Promise.all(this.stopping);
  }

  private async prepare(id: string, config: LanguageServerConfig) {
    const parsed = languageServerConfiguration.parse(config);
    const now = Date.now();
    for (const [session, approval] of this.approvals)
      if (approval.expires < now) this.approvals.delete(session);
    this.approvals.delete(id);
    if (
      this.closing ||
      this.preparing.size + this.approvals.size >= MAX_CONNECTIONS
    )
      throw Error("Language server limit");
    if (this.running(id) || this.runs.get(id)?.status.state === "stopping")
      throw Error("Stop the current language server first");
    const ticket = randomUUID();
    this.preparing.set(id, ticket);
    try {
      const { cwd } = this.store.get(id);
      const approval = await withWorktreeLock(cwd, () => {
        if (this.preparing.get(id) !== ticket || this.closing)
          throw Error("Approval expired");
        return prepareApproval(this.store.get(id), parsed);
      });
      if (this.preparing.get(id) !== ticket || this.closing)
        throw Error("Approval expired");
      this.approvals.set(id, approval);
      return {
        token: approval.token,
        cwd: approval.cwd,
        config: approval.config,
      };
    } finally {
      if (this.preparing.get(id) === ticket) this.preparing.delete(id);
    }
  }

  private status(id: string) {
    const run = this.runs.get(id);
    if (run?.status.state === "connected") {
      try {
        if (checkoutIdentity(run.approval.cwd) !== run.approval.checkout)
          throw Error("Worktree changed");
        verifyExecutable(run.approval);
        verifyLanguageServerProject(run.approval);
      } catch {
        this.fail(id, run, "changed");
      }
    }
    return run?.status;
  }

  private running(id: string) {
    const run = this.runs.get(id);
    return run?.status.state === "starting" || run?.status.state === "connected"
      ? run
      : undefined;
  }

  private async start(id: string, token: string) {
    const approval = this.approvals.get(id);
    if (!approval || approval.token !== token || this.closing)
      throw Error("Approval expired");
    this.approvals.delete(id);
    if (
      this.running(id) ||
      this.runs.get(id)?.status.state === "stopping" ||
      [...this.runs.values()].filter(
        (run) =>
          run.status.state === "starting" || run.status.state === "connected",
      ).length +
        this.stopping.size >=
        MAX_CONNECTIONS
    )
      throw Error("Language server limit");
    const stylesheet = approval.config.tailwindStylesheet;
    const run: Run = {
      status: {
        id: randomUUID(),
        cwd: approval.cwd,
        config: approval.config,
        state: "starting",
      },
      approval,
      ...(stylesheet !== undefined && {
        tailwind: new TailwindReadiness(join(approval.cwd, stylesheet)),
      }),
      view: 0,
      closedView: 0,
      lspVersion: 0,
      diagnosticRevision: 0,
      requests: new Map(),
      callHierarchyPrepare: 0,
      implementationProviders: { primary: false, companion: false },
    };
    this.runs.set(id, run);
    const serverCwd = approval.angularProject?.cwd ?? approval.cwd;
    const uri = pathToFileURL(serverCwd).href;
    try {
      await withWorktreeLock(approval.cwd, async () => {
        if (this.running(id) !== run) throw Error("Stopped");
        await verifyApproval(this.store.get(id), approval);
        if (this.running(id) !== run) throw Error("Stopped");
        if (approval.config.vueTypeScript) {
          run.vue = new VueTypeScript(
            approval.cwd,
            approval.config.vueTypeScript,
            (reason) => this.fail(id, run, reason),
          );
        }
        run.peer = new StdioLanguageServer(
          serverCwd,
          approval.config,
          (method, params) => {
            if (this.running(id) !== run) return;
            run.tailwind?.notification(method, params);
            if (
              method === "language/status" &&
              run.status.state === "connected" &&
              run.javaBuild?.markReady(params)
            ) {
              run.status = { ...run.status, jdtBuild: "ready" };
            }
            const doc = run.document;
            if (method === "tsserver/request" && run.vue) {
              void run.vue
                .relay(params, doc, (response) => {
                  if (this.running(id) === run)
                    run.peer?.notify("tsserver/response", [response]);
                })
                .catch(() => this.fail(id, run, "protocol"));
            }
            if (!doc || method !== "textDocument/publishDiagnostics") return;
            const state = published(
              params,
              approval.cwd,
              doc.path,
              doc.lspVersion,
              doc.lines,
            );
            if (
              state &&
              !(
                state.kind === "unversioned" &&
                doc.diagnostics?.state.kind === "results"
              )
            )
              doc.diagnostics = { revision: ++run.diagnosticRevision, state };
          },
          (reason, frameTooLarge) =>
            this.fail(
              id,
              run,
              run.tailwind && frameTooLarge
                ? "tailwindResponseTooLarge"
                : reason,
            ),
          stylesheet === undefined
            ? undefined
            : (method, params) => {
                const reply = tailwindClientReply(
                  uri,
                  stylesheet,
                  method,
                  params,
                );
                if (
                  reply &&
                  method === "client/registerCapability" &&
                  run.document
                ) {
                  // Tailwind 0.16 installs its open listener after this reply.
                  // It can miss documents opened after its initial scan.
                  const reservation = run.tailwind?.reserveDocumentReopen();
                  if (reservation)
                    queueMicrotask(() =>
                      this.reopenTailwindDocument(id, run, reservation),
                    );
                }
                return reply;
              },
        );
      });
      const peer = run.peer;
      if (!peer || this.running(id) !== run) return run.status;
      const workspaceFolders = [{ uri, name: basename(serverCwd) }];
      let companionImplementation = false;
      if (run.vue) {
        const support = await run.vue.initialize({
          rootUri: uri,
          workspaceFolders,
        });
        if (this.running(id) !== run) return run.status;
        if (!support) {
          this.fail(id, run, "vueTypeScriptUnsupported");
          return run.status;
        }
        companionImplementation = support.features.includes("implementation");
      }
      const reply = await peer.request("initialize", {
        processId: process.pid,
        clientInfo: { name: "Grove" },
        rootUri: uri,
        workspaceFolders,
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          ...(approval.config.language === "java" && {
            workspace: { textDocumentContent: { dynamicRegistration: false } },
          }),
          ...(stylesheet !== undefined && {
            workspace: { configuration: true },
            experimental: { tailwind: { projectDetails: true } },
          }),
          textDocument: {
            publishDiagnostics: { versionSupport: true },
            completion: {
              completionItem: { snippetSupport: !!run.vue },
              ...(stylesheet !== undefined && {
                contextSupport: true,
                completionList: { itemDefaults: ["data", "editRange"] },
              }),
            },
            hover: { contentFormat: ["plaintext"] },
            implementation: { linkSupport: true },
            callHierarchy: { dynamicRegistration: false },
            ...(approval.config.language === "java" && {
              definition: { linkSupport: true },
            }),
            documentSymbol: {
              hierarchicalDocumentSymbolSupport: true,
              symbolKind: { valueSet: documentSymbolKinds },
            },
          },
        },
        ...(approval.config.language === "java" && {
          initializationOptions: {
            extendedClientCapabilities: { classFileContentsSupport: true },
            ...(approval.config.jdtBuild && {
              settings: { java: { autobuild: { enabled: false } } },
            }),
          },
        }),
        ...(approval.config.language === "go" && {
          initializationOptions: {
            vulncheck: "Off",
            linksInHover: false,
            fileWatcher: "fsnotify",
          },
        }),
      });
      if (this.running(id) !== run) return run.status;
      if (!run.vue && requiresVueTypeScript(reply)) {
        this.fail(id, run, "vueTypeScriptRequired");
        return run.status;
      }
      let support;
      try {
        support = capabilities(reply);
      } catch {
        this.fail(id, run, "protocol");
        return run.status;
      }
      if (!support) this.fail(id, run, "unsupported");
      else {
        try {
          await this.confirmOwnership(id, run);
        } catch {
          this.fail(id, run, "changed");
          return run.status;
        }
        if (this.running(id) !== run) return run.status;
        peer.notify("initialized", {});
        run.sync = support.sync;
        run.save = support.save;
        if (approval.config.language === "java")
          run.classSourceMethod = classSourceMethod(reply);
        run.implementationProviders = {
          primary: support.features.includes("implementation"),
          companion: companionImplementation,
        };
        if (approval.config.jdtBuild && supportsJavaProjectBuild(reply)) {
          const previous = this.javaOutputs.get(id);
          const outputs =
            previous?.checkout === approval.checkout
              ? previous
              : {
                  checkout: approval.checkout,
                  versions: new Map<string, string>(),
                };
          this.javaOutputs.set(id, outputs);
          run.javaBuild = new JavaProjectBuild(peer, outputs.versions);
        }
        run.status = {
          ...run.status,
          state: "connected",
          ...(run.javaBuild && { jdtBuild: "loading" }),
          features:
            companionImplementation && !run.implementationProviders.primary
              ? [...support.features, "implementation"]
              : support.features,
        };
      }
    } catch (error) {
      this.fail(
        id,
        run,
        error instanceof RpcFailure
          ? error.reason === "request"
            ? "protocol"
            : error.reason
          : run.peer
            ? "protocol"
            : "changed",
      );
    }
    return run.status;
  }

  private fail(id: string, run: Run, reason: FailureReason) {
    if (this.running(id) !== run) return;
    run.angularTemplate?.controller.abort();
    run.document?.controller.abort();
    run.document = undefined;
    run.status = { ...run.status, state: "failed", reason };
    void this.drain(run, false);
  }

  private async stop(id: string, connection: string) {
    const run = this.runs.get(id);
    if (!run || run.status.id !== connection) return false;
    if (run.stop) return run.stop;
    this.approvals.delete(id);
    this.preparing.delete(id);
    run.angularTemplate?.controller.abort();
    run.document?.controller.abort();
    const graceful = run.status.state === "connected";
    run.status = { ...run.status, state: "stopping" };
    run.stop = (async () => {
      await this.drain(run, graceful);
      if (this.runs.get(id) === run) this.runs.delete(id);
      return true;
    })();
    return run.stop;
  }

  private drain(run: Run, graceful: boolean) {
    if (run.draining) return run.draining;
    const closed = Promise.all([
      run.peer?.stop(graceful),
      run.vue?.peer.stop(graceful),
    ]).then(() => {});
    run.draining = closed;
    this.stopping.add(closed);
    void closed.then(() => this.stopping.delete(closed));
    return closed;
  }

  private connected(id: string, connection: string) {
    const run = this.runs.get(id);
    if (
      run?.status.id === connection &&
      run.status.state === "connected" &&
      run.peer
    )
      return { run, peer: run.peer, status: run.status };
  }

  private async confirmOwnership(id: string, run: Run) {
    const session = this.store.get(id);
    if (
      session.cwd !== run.approval.cwd ||
      (await verifyCheckout(session)) !== run.approval.checkout
    ) {
      throw Error("Worktree changed");
    }
    verifyExecutable(run.approval);
    verifyLanguageServerProject(run.approval);
  }

  private closeView(id: string, connection: string, view: number) {
    const active = this.connected(id, connection);
    if (!active) return;
    const { run, peer } = active;
    run.closedView = Math.max(run.closedView, view);
    const probe = run.angularTemplate;
    if (probe && probe.view <= view) {
      run.angularTemplate = undefined;
      probe.controller.abort();
      if (!probe.outcome) {
        try {
          peer.notify("textDocument/didClose", {
            textDocument: { uri: probe.uri },
          });
        } catch {
          this.fail(id, run, "protocol");
        }
      }
    }
    if (run.document && run.document.view <= view) {
      const { uri, controller } = run.document;
      run.document = undefined;
      controller.abort();
      try {
        const params = { textDocument: { uri } };
        run.vue?.peer.notify("textDocument/didClose", params);
        peer.notify("textDocument/didClose", params);
      } catch {
        this.fail(id, run, "protocol");
      }
    }
  }

  private reopenTailwindDocument(
    id: string,
    run: Run,
    reservation: AbortSignal,
  ) {
    const { document, peer, tailwind } = run;
    if (
      !document ||
      !peer ||
      this.running(id) !== run ||
      !tailwind?.canReopenDocument(reservation)
    )
      return;
    const { uri, languageId, lspVersion: version, text } = document;
    try {
      peer.notify("textDocument/didClose", { textDocument: { uri } });
      peer.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version, text },
      });
    } catch {
      this.fail(id, run, "protocol");
    }
  }

  private invalidateAngularView(id: string, run: Run, view: number) {
    run.unavailableAngularView = view;
    this.closeView(id, run.status.id, view);
  }

  private probeAngularTemplate(
    id: string,
    run: Run,
    peer: StdioLanguageServer,
    project: string,
    uri: string,
    view: number,
  ) {
    const textDocument = { uri };
    const controller = new AbortController();
    const requestedAt = Date.now();
    // ngserver needs an open document to resolve template ownership. Do not
    // send the editor buffer before it identifies a component in this project.
    peer.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "html",
        version: ++run.lspVersion,
        text: "",
      },
    });
    const probe: AngularTemplateProbe = {
      view,
      uri,
      controller,
      completion: peer
        .request(
          "angular/getComponentsWithTemplateFile",
          { textDocument },
          controller.signal,
        )
        .then((result) =>
          angularTemplateOwner(
            result,
            run.status.cwd,
            project,
            requestedAt,
            controller.signal,
          ),
        )
        .then(
          (owner) => owner ?? ("unsupported" as const),
          () => "failed" as const,
        )
        .then((outcome) => {
          if (run.angularTemplate !== probe || this.running(id) !== run) return;
          probe.outcome = outcome;
          try {
            peer.notify("textDocument/didClose", { textDocument });
          } catch {
            this.fail(id, run, "protocol");
          }
        }),
    };
    run.angularTemplate = probe;
    return probe;
  }

  private async sync(
    id: string,
    connection: string,
    snapshot: Snapshot,
  ): Promise<"synced" | "stale" | "unsupported" | "limit" | "failed"> {
    const active = this.connected(id, connection);
    if (!active) return "stale";
    const { run, peer, status } = active;
    const { path, view, version, text } =
      languageServerSnapshot.parse(snapshot);
    const languageId = languageForDocument(status.config, path);
    if (!languageId) return "unsupported";
    const angularProject = status.config.angularProject;
    if (
      /\p{Surrogate}/u.test(text) ||
      text.includes("\0") ||
      Buffer.byteLength(text) > LANGUAGE_SERVER_BUFFER_BYTES
    ) {
      this.closeView(id, connection, view);
      return "limit";
    }
    const outcome = await withWorktreeLock(status.cwd, async () => {
      if (run.unavailableAngularView === view && run.view <= view)
        return "unsupported";
      const previous = run.document;
      if (this.running(id) !== run || obsoleteSnapshot(run, snapshot))
        return "stale";
      try {
        await this.confirmOwnership(id, run);
      } catch {
        this.fail(id, run, "changed");
        return "failed";
      }
      let uri: string;
      try {
        const file = await checked(status.cwd, path);
        uri = pathToFileURL(file.file).href;
        const probe = run.angularTemplate;
        if (probe?.view === view && probe.uri !== uri) return "stale";
        if (
          angularProject !== undefined &&
          !(await inAngularProject(status.cwd, angularProject, path))
        ) {
          this.invalidateAngularView(id, run, view);
          return "unsupported";
        }
      } catch {
        return "failed";
      }
      if (this.running(id) !== run || view <= run.closedView || view < run.view)
        return "stale";
      if (view > run.view && run.view > 0)
        this.closeView(id, connection, run.view);
      if (this.running(id) !== run) return "failed";
      let angularOwner =
        previous?.view === view ? previous.angularOwner : undefined;
      if (
        angularProject !== undefined &&
        languageId === "html" &&
        !angularOwner
      ) {
        const probe = run.angularTemplate;
        if (!probe) {
          run.view = view;
          try {
            return this.probeAngularTemplate(
              id,
              run,
              peer,
              angularProject,
              uri,
              view,
            );
          } catch {
            this.fail(id, run, "protocol");
            return "failed";
          }
        }
        if (!probe.outcome) return probe;
        if (typeof probe.outcome === "string") return probe.outcome;
        angularOwner = probe.outcome;
      }
      if (
        angularProject !== undefined &&
        angularOwner &&
        !(await angularDocumentInScope(
          status.cwd,
          angularProject,
          path,
          angularOwner,
        ))
      ) {
        this.invalidateAngularView(id, run, view);
        return "unsupported";
      }
      if (this.running(id) !== run || view <= run.closedView || view < run.view)
        return "stale";
      if (previous?.view === view && previous.version === version)
        return previous.text === text ? "synced" : "stale";
      const document: Document = {
        ...snapshot,
        angularOwner,
        uri,
        languageId,
        lspVersion: ++run.lspVersion,
        lines: text.split(/\r\n|\n|\r/),
        controller: new AbortController(),
      };
      run.document = document;
      run.angularTemplate = undefined;
      run.view = view;
      previous?.controller.abort();
      const textDocument = { uri, version: document.lspVersion };
      try {
        if (previous?.view !== view) {
          const params = {
            textDocument: {
              ...textDocument,
              languageId,
              text,
            },
          };
          run.vue?.peer.notify("textDocument/didOpen", params);
          peer.notify("textDocument/didOpen", params);
        } else {
          const fullRange = {
            start: { line: 0, character: 0 },
            end: {
              line: previous.lines.length - 1,
              character: previous.lines.at(-1)?.length ?? 0,
            },
          };
          run.vue?.change(textDocument, text, fullRange);
          peer.notify("textDocument/didChange", {
            textDocument,
            contentChanges: [
              run.sync === 2 ? { range: fullRange, text } : { text },
            ],
          });
        }
      } catch {
        this.fail(id, run, "protocol");
        return "failed";
      }
      return "synced";
    });
    if (typeof outcome === "string") return outcome;
    await outcome.completion;
    return this.sync(id, connection, snapshot);
  }

  private async prepareJavaBuild(
    id: string,
    connection: string,
    snapshot: Snapshot,
  ): Promise<JavaBuildPlan> {
    const active = this.connected(id, connection);
    if (!active) return { kind: "stale" };
    const { run, status } = active;
    if (!run.javaBuild) return { kind: "unsupported" };
    const doc = run.document;
    if (
      !doc ||
      doc.languageId !== "java" ||
      !doc.path.endsWith(".java") ||
      snapshot.path !== doc.path ||
      snapshot.view !== doc.view ||
      snapshot.version !== doc.version ||
      snapshot.text !== doc.text
    )
      return { kind: "stale" };
    return run.javaBuild.prepare({
      cwd: status.cwd,
      path: doc.path,
      uri: doc.uri,
      text: doc.text,
      signal: doc.controller.signal,
      isCurrent: () => this.connected(id, connection)?.run.document === doc,
      isConnected: () => this.connected(id, connection)?.run === run,
      verifyOwnership: () => this.confirmOwnership(id, run),
    });
  }

  private async saved(id: string, connection: string, snapshot: Snapshot) {
    const active = this.connected(id, connection);
    const save = active?.run.save;
    if (!active || !save) return false;
    if ((await this.sync(id, connection, snapshot)) !== "synced") return false;
    const { run, peer, status } = active;
    const doc = run.document;
    const current = () => this.running(id) === run && run.document === doc;
    if (!doc || doc.view !== snapshot.view || doc.version !== snapshot.version)
      return false;
    return withWorktreeLock(status.cwd, async () => {
      if (!current() || doc.saved) return false;
      try {
        await this.confirmOwnership(id, run);
        const file = await checked(status.cwd, doc.path);
        if (file.stat.size > LANGUAGE_SERVER_BUFFER_BYTES + 3) return false;
        const disk = editorText(await readCheckedBytes(file)).replace(
          /^\uFEFF/,
          "",
        );
        if (!current() || disk !== doc.text) return false;
        const project = status.config.angularProject;
        if (
          project !== undefined &&
          !(await angularDocumentInScope(
            status.cwd,
            project,
            doc.path,
            doc.angularOwner,
          ))
        ) {
          if (current()) this.invalidateAngularView(id, run, doc.view);
          return false;
        }
        if (!current()) return false;
        peer.notify("textDocument/didSave", {
          textDocument: { uri: doc.uri },
          ...(save.includeText && { text: doc.text }),
        });
        doc.saved = true;
        return true;
      } catch {
        this.fail(id, run, "changed");
        return false;
      }
    });
  }

  private async diagnostics(
    id: string,
    connection: string,
    view: number,
    version: number,
    known: number,
  ) {
    const active = this.connected(id, connection);
    if (!active) return;
    const { run, status } = active;
    const unavailable = () => ({
      revision: run.diagnosticRevision,
      state: { kind: "unsupported" as const },
    });
    if (run.unavailableAngularView === view && run.view <= view)
      return unavailable();
    const doc = run.document;
    if (!doc || doc.view !== view || doc.version !== version) return;
    const current = () => this.running(id) === run && run.document === doc;
    const project = status.config.angularProject;
    if (
      project !== undefined &&
      !(await angularDocumentInScope(
        status.cwd,
        project,
        doc.path,
        doc.angularOwner,
      ))
    ) {
      if (!current()) return;
      this.invalidateAngularView(id, run, doc.view);
      return unavailable();
    }
    const diagnostics = doc.diagnostics;
    if (!diagnostics || diagnostics.revision === known) return;
    try {
      await this.confirmOwnership(id, run);
      await checked(status.cwd, doc.path);
    } catch {
      this.fail(id, run, "changed");
      return;
    }
    if (current()) return doc.diagnostics;
  }

  private async javaSource(
    id: string,
    connection: string,
    target: string,
    request: string,
  ): Promise<JavaSourceResult> {
    const active = this.connected(id, connection);
    if (!active) return { kind: "stale" };
    const { run, peer, status } = active;
    const document = run.document;
    const search = document?.javaDefinitionSearch;
    const definition = search?.candidates.get(target);
    if (!document || !search || !definition) return { kind: "stale" };
    if (run.requests.has(request) || run.requests.size >= MAX_EDITOR_QUERIES)
      return { kind: "failed" };
    const cancel = new AbortController();
    run.requests.set(request, cancel);
    const signal = AbortSignal.any([document.controller.signal, cancel.signal]);
    const current = () =>
      !signal.aborted &&
      this.running(id) === run &&
      run.document === document &&
      document.javaDefinitionSearch === search;
    const validSourceDocument = async () => {
      try {
        await this.confirmOwnership(id, run);
      } catch {
        this.fail(id, run, "changed");
        return false;
      }
      if (!current()) return false;
      return checked(status.cwd, document.path).then(
        () => true,
        () => false,
      );
    };
    try {
      if (!(await validSourceDocument()) || !current())
        return { kind: "stale" };
      const reply = await peer
        .request(search.method, { uri: definition.uri }, signal)
        .catch(() => undefined);
      return current() && (await validSourceDocument()) && current()
        ? classSource(search.method, reply, definition.range)
        : { kind: "stale" };
    } finally {
      run.requests.delete(request);
    }
  }

  private async callHierarchy(
    id: string,
    connection: string,
    snapshot: Snapshot,
    query: CallHierarchyQuery,
    request: string,
  ): Promise<CallHierarchyResult> {
    const active = this.connected(id, connection);
    if (!active) return { kind: "stale" };
    const { run, peer, status } = active;
    if (!status.features.includes("callHierarchy"))
      return { kind: "unsupported" };
    if (run.requests.has(request) || run.requests.size >= MAX_EDITOR_QUERIES)
      return { kind: "failed" };
    const cancel = new AbortController();
    run.requests.set(request, cancel);
    try {
      if (query.kind === "prepare") {
        if (obsoleteSnapshot(run, snapshot)) return { kind: "stale" };
        const preparation = ++run.callHierarchyPrepare;
        run.document?.callHierarchy?.controller.abort();
        const synced = await this.sync(id, connection, snapshot);
        if (synced !== "synced") return { kind: synced };
        if (preparation !== run.callHierarchyPrepare) return { kind: "stale" };
      }
      const doc = run.document;
      if (
        !doc ||
        cancel.signal.aborted ||
        this.running(id) !== run ||
        doc.path !== snapshot.path ||
        doc.view !== snapshot.view ||
        doc.version !== snapshot.version ||
        doc.text !== snapshot.text
      )
        return { kind: "stale" };
      if (query.kind === "prepare") {
        if (!validPosition(doc.lines, query.position)) return { kind: "stale" };
        doc.callHierarchy = new CallHierarchySearch(
          status.cwd,
          doc,
          status.config.angularProject,
          status.config.language === "java",
        );
      }
      const search = doc.callHierarchy;
      if (!search) return { kind: "stale" };
      const signal = AbortSignal.any([
        cancel.signal,
        doc.controller.signal,
        search.controller.signal,
      ]);
      const current = () =>
        !signal.aborted &&
        this.running(id) === run &&
        run.document === doc &&
        doc.callHierarchy === search;
      const item =
        query.kind === "prepare" ? undefined : search.target(query.id);
      const owned = async () => {
        try {
          await this.confirmOwnership(id, run);
          await checked(status.cwd, doc.path);
        } catch {
          if (current()) this.fail(id, run, "changed");
          return false;
        }
        return current();
      };
      let method: string;
      let params: object;
      if (query.kind === "prepare") {
        method = "textDocument/prepareCallHierarchy";
        params = { textDocument: { uri: doc.uri }, position: query.position };
      } else {
        if (
          !item ||
          !(await owned()) ||
          !(await search.currentBranch(item, signal))
        )
          return { kind: "stale" };
        method =
          query.kind === "incoming"
            ? "callHierarchy/incomingCalls"
            : "callHierarchy/outgoingCalls";
        params = { item: item.raw };
      }
      const requestedAt = Date.now();
      let reply: unknown;
      try {
        reply = await peer.request(method, params, signal);
      } catch (error) {
        if (!current()) return { kind: "stale" };
        return {
          kind:
            error instanceof RpcFailure && error.code === -32601
              ? "unsupported"
              : "failed",
        };
      }
      if (!current()) return { kind: "stale" };
      const result = await search.collect(
        reply,
        query.kind,
        item,
        requestedAt,
        signal,
      );
      if (
        !(await owned()) ||
        (item && !(await search.currentBranch(item, signal))) ||
        !current()
      )
        return { kind: "stale" };
      return result ? search.accept(result) : { kind: "failed" };
    } finally {
      run.requests.delete(request);
    }
  }

  private async editorQuery(
    id: string,
    connection: string,
    snapshot: Snapshot,
    query: EditorQuery,
    request?: string,
  ): Promise<LanguageResult> {
    if (request === undefined)
      return this.query(id, connection, snapshot, query);
    const run = this.connected(id, connection)?.run;
    if (!run) return { kind: "stale" };
    if (run.requests.has(request) || run.requests.size >= MAX_EDITOR_QUERIES)
      return { kind: "failed" };
    const cancel = new AbortController();
    run.requests.set(request, cancel);
    try {
      return await this.query(id, connection, snapshot, query, cancel.signal);
    } finally {
      run.requests.delete(request);
    }
  }

  private async query(
    id: string,
    connection: string,
    snapshot: Snapshot,
    query: EditorQuery,
    cancellation?: AbortSignal,
  ): Promise<LanguageResult> {
    const { feature } = query;
    const active = this.connected(id, connection);
    if (!active) return { kind: "stale" };
    const { run, peer, status } = active;
    if (!status.features.includes(feature)) return { kind: "unsupported" };
    const synced = await this.sync(id, connection, snapshot);
    if (synced !== "synced") return { kind: synced };
    const doc = run.document;
    let projectSignal: AbortSignal | undefined;
    let javaDefinitionSearch: JavaDefinitionSearch | undefined;
    const current = () =>
      !cancellation?.aborted &&
      !projectSignal?.aborted &&
      this.running(id) === run &&
      run.document === doc &&
      doc?.view === snapshot.view &&
      doc.version === snapshot.version &&
      (javaDefinitionSearch === undefined ||
        doc.javaDefinitionSearch === javaDefinitionSearch);
    if (!doc || !current()) return { kind: "stale" };
    if (
      feature !== "documentSymbol" &&
      !validPosition(doc.lines, query.position)
    )
      return { kind: "stale" };
    if (feature === "definition" && run.classSourceMethod) {
      javaDefinitionSearch = {
        method: run.classSourceMethod,
        candidates: new Map(),
      };
      doc.javaDefinitionSearch = javaDefinitionSearch;
    }
    const requestedAt = Date.now();
    const params = {
      textDocument: { uri: doc.uri },
      ...("position" in query && { position: query.position }),
      ...(feature === "references" && {
        context: { includeDeclaration: true },
      }),
      ...(feature === "completion" &&
        run.tailwind && {
          context: { triggerKind: COMPLETION_INVOKED },
        }),
    };
    let signal = cancellation
      ? AbortSignal.any([doc.controller.signal, cancellation])
      : doc.controller.signal;
    if (run.tailwind) {
      // Tailwind can announce initialization even when building the CSS failed.
      projectSignal = await run.tailwind.wait(signal);
      if (!current()) return { kind: "stale" };
      if (projectSignal) signal = AbortSignal.any([signal, projectSignal]);
      const project =
        projectSignal === undefined
          ? undefined
          : await peer
              .request("@/tailwindCSS/getProject", params.textDocument, signal)
              .catch(() => undefined);
      if (!current()) return { kind: "stale" };
      if (!activeTailwindV4Project(project)) {
        this.fail(id, run, "tailwindProjectUnavailable");
        return { kind: "failed" };
      }
    }
    const primaryReply =
      feature === "implementation" && !run.implementationProviders.primary
        ? undefined
        : peer
            .request(`textDocument/${feature}`, params, signal)
            .then((reply) => ({
              reply,
              items:
                feature === "completion"
                  ? completions(reply, doc.lines, query.position, {
                      snippets: !!run.vue,
                      tailwind: run.tailwind !== undefined,
                    })
                  : undefined,
            }));
    const hasVueCompletion =
      run.vue && feature === "completion"
        ? primaryReply?.then(
            ({ items }) => Boolean(items?.length),
            () => false,
          )
        : undefined;
    const [primary, typescript] = await Promise.allSettled([
      primaryReply,
      feature === "documentSymbol"
        ? undefined
        : run.vue?.query(feature, params, signal, hasVueCompletion),
    ]);
    const response = primary.status === "fulfilled" ? primary.value : undefined;
    const reply = response?.reply;
    const semantic =
      typescript.status === "fulfilled" ? typescript.value : undefined;
    if (response === undefined && semantic === undefined)
      return { kind: current() ? "failed" : "stale" };
    if (!current()) return { kind: "stale" };
    try {
      await this.confirmOwnership(id, run);
      await checked(status.cwd, doc.path);
    } catch {
      this.fail(id, run, "changed");
      return { kind: "stale" };
    }
    const angularProject = status.config.angularProject;
    if (
      angularProject !== undefined &&
      !(await angularDocumentInScope(
        status.cwd,
        angularProject,
        doc.path,
        doc.angularOwner,
      ))
    ) {
      if (!current()) return { kind: "stale" };
      this.invalidateAngularView(id, run, doc.view);
      return { kind: "unsupported" };
    }
    if (!current()) return { kind: "stale" };
    if (feature === "documentSymbol") {
      const symbols = parseDocumentSymbols(reply, {
        cwd: status.cwd,
        path: doc.path,
        lines: doc.lines,
      });
      return symbols ? { kind: feature, symbols } : { kind: "failed" };
    }
    if (feature === "completion") {
      const items = response?.items ?? [];
      if (semantic !== undefined) {
        const known = new Set(items.map(({ label }) => label));
        const other = completions(semantic, doc.lines, query.position, {
          snippets: true,
        }).filter(({ label }) => !known.has(label));
        items.unshift(...other);
      }
      return { kind: feature, items };
    }
    if (feature === "hover")
      return { kind: feature, text: hoverText(semantic) ?? hoverText(reply) };
    const javaTargets: JavaDefinition[] = [];
    const javaCandidates = javaDefinitionSearch?.candidates;
    const parsed = locations(reply, status.cwd, {
      skipJdt: run.classSourceMethod !== undefined && feature !== "definition",
      acceptExternal:
        javaCandidates &&
        ((uri, range) => {
          const label = jdtContentsLabel(uri);
          if (label === undefined) return false;
          const id = randomUUID();
          // JDT LS uses an empty range at (0,0) when it cannot locate the binary declaration.
          const unresolved =
            range.start.line === 0 &&
            range.start.character === 0 &&
            comparePositions(range.start, range.end) === 0;
          const location = unresolved ? undefined : range;
          javaCandidates.set(id, { uri, range: location });
          javaTargets.push({ id, label, ...(location && { range: location }) });
          return true;
        }),
    });
    if (semantic !== undefined) {
      const fromTypeScript = locations(semantic, status.cwd);
      const unique = new Map(
        [...fromTypeScript.targets, ...parsed.targets].map((target) => [
          JSON.stringify(target),
          target,
        ]),
      );
      parsed.targets = [...unique.values()];
      parsed.excluded ||= fromTypeScript.excluded;
    }
    const targets = [];
    const files = new Map<
      string,
      { lines: string[]; version: string } | undefined
    >();
    let remainingBytes = MAX_LOCATION_SOURCE_BYTES;
    let changed = false;
    for (const target of parsed.targets) {
      if (!current()) return { kind: "stale" };
      if (target.path === doc.path) {
        const range = alignedRange(doc.lines, target.range);
        if (range) targets.push({ ...target, range });
        continue;
      }
      if (!files.has(target.path)) {
        files.set(target.path, undefined);
        if (
          angularProject !== undefined &&
          !(await inAngularProject(status.cwd, angularProject, target.path))
        )
          continue;
        try {
          const file = await checked(status.cwd, target.path);
          // A server location in a closed document has no version. A file
          // modified during the request cannot be verified against that reply.
          if (file.stat.ctimeMs >= requestedAt || Date.now() < requestedAt) {
            changed = true;
          } else if (file.stat.size <= remainingBytes) {
            remainingBytes -= file.stat.size;
            const source = editorText(await readCheckedBytes(file));
            files.set(target.path, {
              lines: source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/),
              version: fileTextVersion(source),
            });
          }
        } catch {
          // A result can refer to a file removed while the server was answering.
        }
      }
      const file = files.get(target.path);
      const range = file && alignedRange(file.lines, target.range);
      if (file && range)
        targets.push({ ...target, range, version: file.version });
    }
    if (!current()) return { kind: "stale" };
    try {
      await this.confirmOwnership(id, run);
    } catch {
      this.fail(id, run, "changed");
      return { kind: "stale" };
    }
    if (!current()) return { kind: "stale" };
    const incompleteImplementation =
      feature === "implementation" &&
      ((run.implementationProviders.primary && response === undefined) ||
        (run.implementationProviders.companion && semantic === undefined));
    if (incompleteImplementation && !targets.length) return { kind: "failed" };
    return {
      kind: feature,
      targets:
        feature === "implementation"
          ? [
              ...new Map(
                targets.map((target) => [
                  JSON.stringify([target.path, target.range.start]),
                  target,
                ]),
              ).values(),
            ]
          : targets,
      excluded:
        incompleteImplementation ||
        parsed.excluded ||
        targets.length !== parsed.targets.length,
      ...(changed && { changed }),
      ...(javaTargets.length > 0 && { javaTargets }),
    };
  }
}
