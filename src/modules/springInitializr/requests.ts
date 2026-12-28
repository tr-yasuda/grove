import { randomUUID } from "node:crypto";
import { canPublishOnLinux } from "../../platform/publishDirectory.ts";
import {
  createSpringProject,
  selectSpringProjectParent,
  type SpringProjectParent,
  type SpringProjectResult,
} from "./project.ts";
import type { SpringProjectRequest } from "./request.ts";

export type SpringProjectStatus = { kind: "running" } | SpringProjectResult;
export type SpringProjectChoice = { id: string; path: string };

export class SpringProjects {
  private choice?: SpringProjectParent & SpringProjectChoice;
  private status?: SpringProjectStatus;
  private engineAvailable?: Promise<boolean>;

  async choose(path: string): Promise<SpringProjectChoice> {
    const parent = await selectSpringProjectParent(path);
    const id = randomUUID();
    this.choice = { ...parent, id };
    return { id, path: parent.path };
  }

  async view() {
    this.engineAvailable ??= canPublishOnLinux();
    return {
      supported: process.platform === "linux",
      engineAvailable: await this.engineAvailable,
      status: this.status,
    };
  }

  dismiss() {
    if (this.status?.kind !== "running") this.status = undefined;
  }

  async create({
    parentId,
    ...request
  }: SpringProjectRequest): Promise<SpringProjectResult> {
    if (this.status?.kind === "running") return { kind: "busy" };
    if (!this.choice || this.choice.id !== parentId)
      return { kind: "selection-expired" };
    this.status = { kind: "running" };
    try {
      this.status = await createSpringProject(this.choice, request);
    } catch {
      this.status = { kind: "destination-unavailable" };
    }
    return this.status;
  }
}
