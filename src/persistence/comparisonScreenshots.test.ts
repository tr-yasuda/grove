import { errorWithMessage } from "../../test/errorWithMessage.ts";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Store } from "../store.ts";
import {
  expireSourceScreenshots,
  readComparisonScreenshots,
} from "./comparisonScreenshots.ts";

it("比較の表示上限と全体の画像上限を超えた組のコピーだけを削除する", () => {
  const store = new Store(":memory:");
  const revision = "a".repeat(40);
  const path = "output/order.png";
  const command = "make test";
  const register = () => {
    const id = randomUUID();
    store.add({
      id,
      name: id,
      cwd: id,
      repo: "repo",
      base: revision,
      archived: 0,
      state: "running",
    });
    return id;
  };
  function pair(source: string, created: number, hasImage: boolean) {
    const batch = randomUUID();
    const children = [register(), register()];
    for (const [side, child] of children.entries()) {
      store.db
        .prepare(`INSERT INTO job_comparisons(child,source,batch,side,target,command,created)
        VALUES(?,?,?,?,?,?,?)`)
        .run(child, source, batch, side, revision, command, created);
      if (hasImage)
        store.db
          .prepare(
            "INSERT INTO job_comparison_screenshots(child,path) VALUES(?,?)",
          )
          .run(child, path);
    }
    expireSourceScreenshots(store.db, source);
    for (const [side, child] of children.entries()) {
      store.finish(
        child,
        "completed",
        [],
        undefined,
        undefined,
        { command, revision, locations: [] },
        hasImage
          ? {
              batch,
              path,
              capture: {
                status: "saved",
                png: Uint8Array.of(side + 1),
                width: 1,
                height: 1,
              },
            }
          : undefined,
      );
    }
    return batch;
  }
  const statuses = (source: string, batch: string) =>
    readComparisonScreenshots(store.db, source, batch).map(
      ({ status }) => status,
    );
  try {
    const sameSource = register();
    const hidden = pair(sameSource, 1, true);
    const visible = pair(sameSource, 2, true);
    for (let created = 3; created <= 11; created++)
      pair(sameSource, created, false);
    expect(statuses(sameSource, hidden)).toEqual(["expired", "expired"]);
    expect(statuses(sameSource, visible)).toEqual(["saved", "saved"]);
    const backdated = pair(sameSource, 0, true);
    expect(statuses(sameSource, backdated)).toEqual(["expired", "expired"]);
    const separateSources = Array.from({ length: 20 }, (_, index) => {
      const source = register();
      return { source, batch: pair(source, index + 12, true) };
    });
    expect(statuses(sameSource, visible)).toEqual(["expired", "expired"]);
    for (const { source, batch } of separateSources)
      expect(statuses(source, batch)).toEqual(["saved", "saved"]);
    expect(
      store.db.prepare("SELECT COUNT(*) AS count FROM job_comparisons").get()
        ?.count,
    ).toBe(64);
  } finally {
    store.db.close();
  }
});

it("旧版で比較履歴が進んだ場合に、再起動で表示範囲外の画像を整理する", () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-comparison-legacy-"));
  const database = join(directory, "grove.sqlite");
  const original = new Store(database);
  const target = "a".repeat(40);
  const command = "make test";
  const path = "output/test.png";
  const source = randomUUID();
  const shown = randomUUID();
  const add = (id: string) =>
    original.add({
      id,
      name: id,
      cwd: id,
      repo: "repo",
      base: target,
      state: "running",
      archived: 0,
    });
  try {
    try {
      add(source);
      const insert = original.db
        .prepare(`INSERT INTO job_comparisons(child,source,batch,side,target,command,created)
        VALUES (?,?,?,0,?,?,?)`);
      add(shown);
      insert.run(shown, source, shown, target, command, 1);
      original.db
        .prepare(
          "INSERT INTO job_comparison_screenshots(child,path) VALUES(?,?)",
        )
        .run(shown, path);
      original.finish(
        shown,
        "completed",
        [],
        undefined,
        undefined,
        { command, revision: target, locations: [] },
        {
          batch: shown,
          path,
          capture: {
            status: "saved",
            width: 1,
            height: 1,
            png: Uint8Array.of(1),
          },
        },
      );
      for (let created = 2; created <= 11; created++) {
        const child = randomUUID();
        add(child);
        insert.run(child, source, child, target, command, created);
        original.finish(child, "completed", []);
      }
      expect(
        readComparisonScreenshots(original.db, source, shown)[0].status,
      ).toBe("saved");
    } finally {
      original.db.close();
    }
    const reopened = new Store(database);
    try {
      expect(readComparisonScreenshots(reopened.db, source, shown)).toEqual([
        { side: 0, status: "expired" },
      ]);
    } finally {
      reopened.db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("終了の保存が失敗したときは画像も戻り、同じ画像で確定し直せる", () => {
  const store = new Store(":memory:");
  const child = randomUUID();
  const target = "a".repeat(40);
  const command = "make test";
  const path = "output/test.png";
  try {
    store.add({
      id: child,
      name: child,
      cwd: child,
      repo: "repo",
      base: target,
      state: "running",
      archived: 0,
    });
    store.db
      .prepare(`INSERT INTO job_comparisons(child,source,batch,side,target,command,created)
      VALUES(?,?,?,0,?,?,0)`)
      .run(child, child, child, target, command);
    store.db
      .prepare("INSERT INTO job_comparison_screenshots(child,path) VALUES(?,?)")
      .run(child, path);
    store.db
      .exec(`CREATE TRIGGER fail_finish BEFORE UPDATE OF state ON sessions WHEN NEW.state='completed'
      BEGIN SELECT RAISE(ABORT, '終了状態の保存に失敗'); END;`);
    const outcome = {
      batch: child,
      path,
      capture: {
        status: "saved" as const,
        width: 1,
        height: 1,
        png: Uint8Array.of(9),
      },
    };
    const finish = () =>
      store.finish(
        child,
        "completed",
        [],
        undefined,
        undefined,
        { command, revision: target, locations: [] },
        outcome,
      );
    expect(finish).toThrow(errorWithMessage("終了状態の保存に失敗"));
    expect(readComparisonScreenshots(store.db, child, child)).toEqual([
      { side: 0, status: "requested" },
    ]);
    expect(store.get(child).state).toBe("running");
    store.db.exec("DROP TRIGGER fail_finish");
    finish();
    expect(readComparisonScreenshots(store.db, child, child)).toEqual([
      {
        side: 0,
        status: "saved",
        width: 1,
        height: 1,
        url: "data:image/png;base64,CQ==",
      },
    ]);
  } finally {
    store.db.close();
  }
});

it("指定していない比較の画像を登録せず、上限外の旧画像には表示用URLを作らない", () => {
  const store = new Store(":memory:");
  const revision = "a".repeat(40);
  const command = "make test";
  const path = "output/order.png";
  try {
    for (const id of ["source", "left", "right"]) {
      store.add({
        id,
        name: id,
        cwd: id,
        repo: "/repo",
        base: revision,
        archived: 0,
        state: "running",
      });
    }
    const insert = store.db
      .prepare(`INSERT INTO job_comparisons(child,source,batch,side,target,command,created)
      VALUES(?,'source','batch',?,?,?,0)`);
    insert.run("left", 0, revision, command);
    insert.run("right", 1, revision, command);
    const request = store.db.prepare(
      "INSERT INTO job_comparison_screenshots(child,path) VALUES(?,?)",
    );
    request.run("left", path);
    request.run("right", path);

    store.finish(
      "left",
      "completed",
      [],
      undefined,
      undefined,
      { command, revision, locations: [] },
      {
        batch: "another-batch",
        path,
        capture: {
          status: "saved",
          width: 1,
          height: 1,
          png: Uint8Array.of(1),
        },
      },
    );
    store.finish(
      "right",
      "completed",
      [],
      undefined,
      undefined,
      { command, revision, locations: [] },
      {
        batch: "batch",
        path: "output/other.png",
        capture: {
          status: "saved",
          width: 1,
          height: 1,
          png: Uint8Array.of(2),
        },
      },
    );
    expect(readComparisonScreenshots(store.db, "source", "batch")).toEqual([
      { side: 0, status: "requested" },
      { side: 1, status: "requested" },
    ]);

    store.db
      .prepare(
        "UPDATE job_comparison_screenshots SET status='saved',width=1,height=1,png=zeroblob(?) WHERE child='right'",
      )
      .run(2 * 1024 * 1024 + 1);
    expect(readComparisonScreenshots(store.db, "source", "batch")).toEqual([
      { side: 0, status: "requested" },
      { side: 1, status: "invalid" },
    ]);
  } finally {
    store.db.close();
  }
});
