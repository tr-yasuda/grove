import { fileURLToPath } from "node:url";
import { z } from "zod";
import type {
  Feature,
  LanguageServerConfig,
  Range,
  SupportedFeature,
} from "./contracts.ts";
import { capabilities, completionEntries } from "./responses.ts";
import { StdioLanguageServer } from "./transport.ts";

const tsServerCommand = "typescript.tsserverRequest";
const SUPPLEMENT_WAIT_AFTER_VUE_REPLY_MS = 500;
const vueRequest = z.tuple([
  z.tuple([z.int().positive(), z.string(), z.unknown()]),
]);
const supportedRequests = new Set([
  "_vue:projectInfo",
  "_vue:getComponentDirectives",
  "_vue:getComponentMeta",
  "_vue:getComponentNames",
  "_vue:getComponentProps",
  "_vue:getComponentSlots",
  "_vue:getElementAttrs",
  "_vue:getElementNames",
  "_vue:isRefAtPosition",
  "_vue:resolveModuleName",
  "_vue:quickinfo",
]);

const hybridVueServer = z.object({
  serverInfo: z.object({
    name: z.literal("@vue/language-server"),
    version: z.string().startsWith("3."),
  }),
});

export function requiresVueTypeScript(initializeReply: unknown) {
  return hybridVueServer.safeParse(initializeReply).success;
}

export class VueTypeScript {
  readonly peer: StdioLanguageServer;
  private readonly pluginLocation: string;
  private readonly tsserver: string;
  private sync: 1 | 2 = 2;
  private features: SupportedFeature[] = [];

  constructor(
    cwd: string,
    config: NonNullable<LanguageServerConfig["vueTypeScript"]>,
    ended: (reason: "protocol" | "ended") => void,
  ) {
    this.pluginLocation = config.pluginLocation;
    this.tsserver = config.tsserver;
    this.peer = new StdioLanguageServer(
      cwd,
      {
        executable: config.executable,
        args: config.args,
        language: "typescript",
        suffix: ".vue",
      },
      () => {},
      ended,
    );
  }

  async initialize(params: {
    rootUri: string;
    workspaceFolders: { uri: string; name: string }[];
  }) {
    const reply = await this.peer.request("initialize", {
      ...params,
      processId: process.pid,
      clientInfo: { name: "Grove" },
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        textDocument: {
          completion: { completionItem: { snippetSupport: true } },
        },
      },
      initializationOptions: {
        disableAutomaticTypingAcquisition: true,
        preferences: {
          includeCompletionsForImportStatements: false,
          includeCompletionsForModuleExports: false,
        },
        plugins: [
          {
            name: "@vue/typescript-plugin",
            location: this.pluginLocation,
            languages: ["vue"],
          },
        ],
        tsserver: { path: this.tsserver, useSyntaxServer: "never" },
      },
    });
    const support = capabilities(reply);
    const commands = z
      .object({
        capabilities: z.object({
          executeCommandProvider: z.object({ commands: z.array(z.string()) }),
        }),
      })
      .safeParse(reply);
    if (
      !support ||
      !commands.data?.capabilities.executeCommandProvider.commands.includes(
        tsServerCommand,
      )
    )
      return;
    this.sync = support.sync;
    this.features = support.features;
    this.peer.notify("initialized", {});
    return support;
  }

  async query(
    feature: Feature,
    params: object,
    signal: AbortSignal,
    vueReply: Promise<unknown>,
  ) {
    if (!this.features.includes(feature)) return;
    const supplement = new AbortController();
    const result = this.peer
      .request(
        `textDocument/${feature}`,
        params,
        AbortSignal.any([signal, supplement.signal]),
      )
      .catch(() => undefined);
    const primary = await vueReply.catch(() => undefined);
    const available =
      feature === "completion" ? completionEntries(primary) : primary;
    const canUseVue = Array.isArray(available)
      ? available.length > 0
      : Boolean(available);
    const timeout = canUseVue
      ? setTimeout(() => supplement.abort(), SUPPLEMENT_WAIT_AFTER_VUE_REPLY_MS)
      : undefined;
    try {
      return await result;
    } finally {
      clearTimeout(timeout);
    }
  }

  change(
    textDocument: { uri: string; version: number },
    text: string,
    range: Range,
  ) {
    this.peer.notify("textDocument/didChange", {
      textDocument,
      contentChanges: [this.sync === 2 ? { range, text } : { text }],
    });
  }

  async relay(
    params: unknown,
    document: { uri: string; controller: AbortController } | undefined,
    send: (response: [number, unknown]) => void,
  ) {
    const parsed = vueRequest.safeParse(params);
    if (!parsed.success) return;
    const [[id, command, args]] = parsed.data;
    const requestFile = Array.isArray(args)
      ? args[0]
      : z.object({ file: z.string() }).safeParse(args).data?.file;
    const signal = document?.controller.signal;
    let body: unknown = null;
    if (
      document &&
      supportedRequests.has(command) &&
      requestFile === fileURLToPath(document.uri).replaceAll("\\", "/")
    ) {
      try {
        const result = await this.peer.request(
          "workspace/executeCommand",
          { command: tsServerCommand, arguments: [command, args] },
          signal,
        );
        body =
          z.object({ body: z.unknown() }).safeParse(result).data?.body ?? null;
      } catch {
        // Volar retains its request until it receives a response with this ID.
      }
    }
    send([id, signal?.aborted ? null : body]);
  }
}
