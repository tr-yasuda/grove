import type { DatabaseSync } from "node:sqlite";
import { atomic } from "../../persistence/migrations.ts";
import {
  type LocalWorkItem,
  type LocalWorkItemLink,
  type LocalWorkItemOperation,
  localWorkItemLinkRow,
  localWorkItemRow,
} from "./contracts.ts";

export type SaveLocalWorkItemResult =
  | { kind: "saved"; item: LocalWorkItem }
  | { kind: "stale-state" | "completed" | "selection-unavailable" };

const itemsQuery =
  "SELECT id,title,done,status_version AS statusVersion FROM local_work_items";
const linkColumns =
  "item_id,id,source_base AS sourceBase,base,target,old_path AS oldPath,path,status,mode_change AS modeChange";
const linksQuery = `SELECT ${linkColumns} FROM local_work_item_links`;

function parseLink(row: Record<string, unknown>) {
  return localWorkItemLinkRow.parse({
    ...row,
    modeChange:
      typeof row.modeChange === "string"
        ? (JSON.parse(row.modeChange) as unknown)
        : undefined,
  });
}

export class LocalWorkItemsRepository {
  private readonly database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.database = database;
  }

  list(sessionId: string): LocalWorkItem[] {
    const linksByItem = new Map<unknown, LocalWorkItemLink[]>();
    for (const row of this.database
      .prepare(`${linksQuery} WHERE sid=? ORDER BY rowid`)
      .all(sessionId)) {
      const links = linksByItem.get(row.item_id) ?? [];
      links.push(parseLink(row));
      linksByItem.set(row.item_id, links);
    }
    return this.database
      .prepare(`${itemsQuery} WHERE sid=? ORDER BY done,rowid DESC`)
      .all(sessionId)
      .map((row) => {
        const item = localWorkItemRow.parse(row);
        return { ...item, links: linksByItem.get(item.id) ?? [] };
      });
  }

  link(sessionId: string, itemId: string, linkId: string) {
    const row = this.database
      .prepare(`${linksQuery} WHERE sid=? AND item_id=? AND id=?`)
      .get(sessionId, itemId, linkId);
    return row && parseLink(row);
  }

  private item(sessionId: string, itemId: string): LocalWorkItem {
    const row = this.database
      .prepare(`${itemsQuery} WHERE sid=? AND id=?`)
      .get(sessionId, itemId);
    if (!row) throw Error("作業項目が見つかりません。");
    const links = this.database
      .prepare(`${linksQuery} WHERE sid=? AND item_id=? ORDER BY rowid`)
      .all(sessionId, itemId)
      .map(parseLink);
    return { ...localWorkItemRow.parse(row), links };
  }

  private receipt(sessionId: string, operationId: string) {
    return this.database
      .prepare(
        "SELECT item_id AS itemId,request FROM local_work_item_operations WHERE sid=? AND id=?",
      )
      .get(sessionId, operationId);
  }

  savedResult(sessionId: string, operationId: string) {
    const receipt = this.receipt(sessionId, operationId);
    if (typeof receipt?.itemId !== "string") return;
    return this.item(sessionId, receipt.itemId);
  }

  replayed(
    sessionId: string,
    operation: LocalWorkItemOperation,
  ): SaveLocalWorkItemResult | undefined {
    const receipt = this.receipt(sessionId, operation.operationId);
    if (!receipt) return;
    if (receipt.request !== JSON.stringify(operation))
      throw Error("同じ操作 ID の内容が一致しません。");
    return { kind: "saved", item: this.item(sessionId, operation.itemId) };
  }

  save(
    sessionId: string,
    operation: LocalWorkItemOperation,
    link?: LocalWorkItemLink,
  ): SaveLocalWorkItemResult {
    let result: SaveLocalWorkItemResult | undefined;
    atomic(this.database, () => {
      result = this.replayed(sessionId, operation);
      if (result) return;
      const { itemId } = operation;
      if (operation.kind === "create") {
        this.database
          .prepare("INSERT INTO local_work_items(sid,id,title) VALUES(?,?,?)")
          .run(sessionId, itemId, operation.title);
      } else {
        const current = this.item(sessionId, itemId);
        if (operation.kind === "link" && current.done) {
          result = { kind: "completed" };
          return;
        }
        if (operation.kind === "status") {
          if (operation.statusVersion !== current.statusVersion) {
            result = { kind: "stale-state" };
            return;
          }
          this.database
            .prepare(
              "UPDATE local_work_items SET done=?,status_version=status_version+1 WHERE sid=? AND id=?",
            )
            .run(+operation.done, sessionId, itemId);
        }
      }
      if (link)
        this.database
          .prepare(
            `INSERT INTO local_work_item_links(sid,item_id,id,source_base,base,target,old_path,path,status,mode_change)
           VALUES(?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(sid,item_id,base,target,old_path,path,status) DO NOTHING`,
          )
          .run(
            sessionId,
            itemId,
            link.id,
            link.sourceBase,
            link.base,
            link.target,
            link.oldPath,
            link.path,
            link.status,
            link.modeChange ? JSON.stringify(link.modeChange) : null,
          );
      this.database
        .prepare(
          "INSERT INTO local_work_item_operations(sid,item_id,id,request) VALUES(?,?,?,?)",
        )
        .run(
          sessionId,
          itemId,
          operation.operationId,
          JSON.stringify(operation),
        );
      result = { kind: "saved", item: this.item(sessionId, itemId) };
    });
    if (!result) throw Error("作業項目の保存結果を確認できません。");
    return result;
  }
}
