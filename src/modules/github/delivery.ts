import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GitHubWritePreflightError } from "./preflight.ts";

export function canExecute(active: boolean, uncertain: boolean) {
  return !active && !uncertain;
}

export class GitHubDelivery {
  private readonly db: DatabaseSync;
  private readonly active = new Set<string>();
  constructor(db: DatabaseSync) {
    this.db = db;
  }
  assertIdle(id: string) {
    if (this.active.has(id))
      throw Error("GitHub の操作が終わるまでお待ちください。");
  }
  uncertain(id: string) {
    return this.pending(id)?.uncertain;
  }
  pending(id: string) {
    if (this.active.has(id)) return undefined;
    const row = this.db
      .prepare("SELECT receipt,draft_version FROM github_sends WHERE sid=?")
      .get(id);
    return row
      ? {
          uncertain: z.string().parse(row.receipt),
          draftVersion:
            z.uuid().nullable().parse(row.draft_version) ?? undefined,
        }
      : undefined;
  }
  acknowledge(id: string, receipt: string) {
    if (this.active.has(id)) throw Error("操作中です。");
    this.clear(id, receipt);
  }
  private clear(id: string, receipt: string) {
    if (
      !this.db
        .prepare("DELETE FROM github_sends WHERE sid=? AND receipt=?")
        .run(id, receipt).changes
    )
      throw Error("確認対象が変わりました。再読み込みしてください。");
  }
  async execute(
    id: string,
    label: string,
    send: () => Promise<string>,
    draftVersion?: string,
  ) {
    if (!canExecute(this.active.has(id), !!this.uncertain(id)))
      throw Error("直前の操作の結果を確認してください。");
    const receipt = label + " · " + randomUUID();
    this.db
      .prepare(
        "INSERT INTO github_sends(sid,receipt,draft_version) VALUES(?,?,?)",
      )
      .run(id, receipt, draftVersion ?? null);
    this.active.add(id);
    try {
      const result = await send();
      return { result, receipt };
    } catch (error) {
      if (error instanceof GitHubWritePreflightError) this.clear(id, receipt);
      throw error;
    } finally {
      this.active.delete(id);
    }
  }
}
