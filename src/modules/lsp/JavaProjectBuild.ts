import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { text } from "../git/validation.ts";
import { LANGUAGE_SERVER_BUFFER_BYTES } from "./contracts.ts";
import {
  EclipseBuildRestriction,
  confirmEclipseBuildSettings,
  eclipseBuildSettingKeys,
  eclipseBuildTarget,
  eclipseProjectPath,
  type EclipseBuildRestrictionReason,
} from "./eclipseBuildTarget.ts";
import { RpcFailure, type StdioLanguageServer } from "./transport.ts";

const APPROVAL_LIFETIME_MS = 120_000;
// On a fresh workspace JDT may run a full build. Bound the wait separately
// from interactive requests; stopping the server still interrupts the build.
const PROJECT_BUILD_TIMEOUT_MS = 120_000;
const projectCommand = "java.project.getClasspaths";
const settingsCommand = "java.project.getSettings";
const buildCapabilities = z.object({
  serverInfo: z.object({ name: z.literal("JDT Language Server (Standard)") }),
  capabilities: z.object({
    executeCommandProvider: z.object({ commands: z.array(z.string()) }),
  }),
});

export type JavaBuildOrigin = {
  cwd: string;
  path: string;
  uri: string;
  text: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  isConnected: () => boolean;
  verifyOwnership: () => Promise<void>;
};

type JavaBuildApproval = {
  token: string;
  expires: number;
  origin: JavaBuildOrigin;
  project: string;
  fileVersion: string;
  projectVersion: string;
  inputVersion: string;
  resources: ReadonlyMap<string, string>;
  outputVersion: string;
  readyAt: number;
};

export type JavaBuildResult = {
  kind:
    | "succeeded"
    | "errors"
    | "cancelled"
    | "failed"
    | "unsupported"
    | "stale"
    | "changedDuringBuild"
    | "busy"
    | "unknown";
};
export type JavaBuildPlan =
  | JavaBuildResult
  | {
      kind:
        | "unsaved"
        | "projectUnavailable"
        | "eclipseLoading"
        | EclipseBuildRestrictionReason;
    }
  | {
      kind: "ready";
      token: string;
      cwd: string;
      project: string;
      path: string;
      outputs: string[];
    };

export function supportsJavaProjectBuild(reply: unknown) {
  const value = buildCapabilities.safeParse(reply);
  if (!value.success) return false;
  const { commands } = value.data.capabilities.executeCommandProvider;
  return (
    commands.includes(projectCommand) && commands.includes(settingsCommand)
  );
}

async function savedVersion(origin: JavaBuildOrigin) {
  const target = await checked(origin.cwd, origin.path);
  if (
    target.stat.size > LANGUAGE_SERVER_BUFFER_BYTES + 3 ||
    pathToFileURL(target.file).href !== origin.uri
  )
    return;
  const body = text(await readCheckedBytes(target)).replace(/^\uFEFF/, "");
  if (body === origin.text) return fileIdentity(target.stat);
}

export class JavaProjectBuild {
  private approval?: JavaBuildApproval;
  private active = false;
  private unavailable?: "unknown" | "unsupported";

  private readonly peer: StdioLanguageServer;
  private readonly knownOutputs: Map<string, string>;
  private readyAt?: number;

  constructor(peer: StdioLanguageServer, knownOutputs: Map<string, string>) {
    this.peer = peer;
    this.knownOutputs = knownOutputs;
  }

  markReady(params: unknown) {
    const status = z
      .object({ type: z.literal("ServiceReady") })
      .safeParse(params);
    if (!status.success || this.readyAt !== undefined) return false;
    this.readyAt = Date.now();
    return true;
  }

  cancel(token: string) {
    if (this.approval?.token === token) this.approval = undefined;
  }

  async prepare(origin: JavaBuildOrigin): Promise<JavaBuildPlan> {
    const readyAt = this.readyAt;
    if (readyAt === undefined) return { kind: "eclipseLoading" };
    if (this.unavailable) return { kind: this.unavailable };
    if (this.active) return { kind: "busy" };
    this.approval = undefined;
    this.active = true;
    try {
      const fileVersion = await withWorktreeLock(origin.cwd, async () => {
        if (!origin.isCurrent()) return;
        await origin.verifyOwnership();
        return savedVersion(origin);
      });
      if (!origin.isCurrent()) return { kind: "stale" };
      if (!fileVersion) return { kind: "unsaved" };
      const { project, settings } = await this.projectFor(origin);
      return await withWorktreeLock(origin.cwd, async () => {
        await origin.verifyOwnership();
        const target = await eclipseBuildTarget(
          origin.cwd,
          project,
          readyAt,
          origin.path,
        );
        confirmEclipseBuildSettings(target, origin.cwd, settings);
        if (
          !target.outputEmpty &&
          this.knownOutputs.get(project) !== target.outputVersion
        )
          return { kind: "eclipseExistingOutputs" };
        if ((await savedVersion(origin)) !== fileVersion || !origin.isCurrent())
          return { kind: "stale" };
        const resources = await target.snapshotResources();
        if (!origin.isCurrent()) return { kind: "stale" };
        const token = randomUUID();
        this.approval = {
          token,
          origin,
          project,
          fileVersion,
          projectVersion: target.projectVersion,
          inputVersion: target.inputVersion,
          resources,
          outputVersion: target.outputVersion,
          readyAt,
          expires: Date.now() + APPROVAL_LIFETIME_MS,
        };
        return {
          kind: "ready",
          token,
          cwd: origin.cwd,
          path: origin.path,
          project: target.project,
          outputs: target.outputs,
        };
      });
    } catch (error) {
      if (!origin.isCurrent()) return { kind: "stale" };
      if (error instanceof EclipseBuildRestriction)
        return { kind: error.reason };
      return {
        kind: error instanceof RpcFailure ? "failed" : "projectUnavailable",
      };
    } finally {
      this.active = false;
    }
  }

  async start(token: string): Promise<JavaBuildResult> {
    const approval = this.approval;
    if (!approval || approval.token !== token || this.active)
      return { kind: "stale" };
    this.approval = undefined;
    this.active = true;
    const { origin } = approval;
    try {
      if (!origin.isCurrent() || approval.expires < Date.now())
        return { kind: "stale" };
      const { project, settings } = await this.projectFor(origin);
      if (project !== approval.project) return { kind: "stale" };
      const build = await withWorktreeLock(origin.cwd, async () => {
        const target = await this.currentTarget(approval, origin.isCurrent);
        if (
          !target ||
          target.inputVersion !== approval.inputVersion ||
          target.outputVersion !== approval.outputVersion ||
          (await savedVersion(origin)) !== approval.fileVersion ||
          !origin.isCurrent()
        )
          return;
        confirmEclipseBuildSettings(target, origin.cwd, settings);
        if (approval.expires < Date.now()) return;
        // JDT LS handles didSave's resource refresh before dispatching the next
        // request. didChangeWatchedFiles queues its refresh for a separate job.
        this.peer.notify("textDocument/didSave", {
          textDocument: { uri: origin.uri },
          text: origin.text,
        });
        // Waiting for the build under the worktree lock would delay editor saves.
        return {
          response: this.peer.request(
            "java/buildProjects",
            {
              identifiers: [{ uri: origin.uri }],
              isFullBuild: false,
            },
            undefined,
            PROJECT_BUILD_TIMEOUT_MS,
          ),
        };
      });
      if (!build) return { kind: "stale" };
      const outcome = await this.recordBuildOutcome(build.response);
      if (outcome.kind === "unknown")
        return origin.isCurrent() ? outcome : { kind: "changedDuringBuild" };
      const unchanged = await withWorktreeLock(origin.cwd, async () => {
        const current = await this.currentTarget(approval, origin.isConnected);
        if (!current) return false;
        if (outcome.kind === "succeeded" || outcome.kind === "errors") {
          const reusable = await current
            .reusable(approval.resources)
            .catch(() => false);
          if (!origin.isConnected()) return false;
          if (reusable) this.knownOutputs.set(project, current.outputVersion);
          else this.knownOutputs.delete(project);
        }
        return (
          current.inputVersion === approval.inputVersion &&
          (await savedVersion(origin)) === approval.fileVersion
        );
      }).catch(() => false);
      return unchanged && origin.isCurrent()
        ? outcome
        : { kind: "changedDuringBuild" };
    } catch {
      return { kind: "stale" };
    } finally {
      this.active = false;
    }
  }

  private async recordBuildOutcome(
    reply: Promise<unknown>,
  ): Promise<JavaBuildResult> {
    try {
      switch (await reply) {
        case 0:
          return { kind: "failed" };
        case 1:
          return { kind: "succeeded" };
        case 2:
          return { kind: "errors" };
        case 3:
          return { kind: "cancelled" };
      }
    } catch (error) {
      if (error instanceof RpcFailure && error.code === -32601) {
        this.unavailable = "unsupported";
        return { kind: "unsupported" };
      }
    }
    this.unavailable = "unknown";
    return { kind: "unknown" };
  }

  private async projectFor(origin: JavaBuildOrigin) {
    const [reply, settings] = await Promise.all([
      this.peer.request(
        "workspace/executeCommand",
        {
          command: projectCommand,
          arguments: [origin.uri, { scope: "runtime" }],
        },
        origin.signal,
      ),
      this.peer.request(
        "workspace/executeCommand",
        {
          command: settingsCommand,
          arguments: [origin.uri, eclipseBuildSettingKeys],
        },
        origin.signal,
      ),
    ]);
    return {
      project: eclipseProjectPath(reply, origin.cwd, fileURLToPath(origin.uri)),
      settings,
    };
  }

  private async currentTarget(
    approval: JavaBuildApproval,
    stillValid: () => boolean,
  ) {
    const { origin, projectVersion, project, readyAt } = approval;
    if (!stillValid()) return;
    await origin.verifyOwnership();
    const target = await eclipseBuildTarget(
      origin.cwd,
      project,
      readyAt,
      origin.path,
    );
    if (target.projectVersion === projectVersion && stillValid()) return target;
  }
}
