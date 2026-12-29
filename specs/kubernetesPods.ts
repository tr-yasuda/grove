import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import {
  fixtureKubernetes,
  fixturePod,
  fixturePodPath,
} from "../test/fixtures/kubernetesApi.ts";
import { deferred } from "../test/deferred.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const source = "specs/KubernetesPods.qnt";
typecheckQuint(source);
const checks = JSON.parse(
  quintLines(
    `${source}::KubernetesPods`,
    'val normal = check("none")',
    "List(normal.seen.size(), normal.generated, normal.depth, normal.frontier.size(), normal.failures.size())",
  ).join("\n"),
);
assert.deepEqual(checks, [5, 14, 3, 0, 0]);
const faults = JSON.parse(
  quintLines(
    `${source}::KubernetesPods`,
    'List(check("foreign").failures == Set("ApprovedRequestOnly"), check("lateApproval").failures == Set("ApprovedRequestOnly"), check("lateResult").failures == Set("CurrentPodOnly"), check("replacedPod").failures == Set("CurrentPodOnly"))',
  ).join("\n"),
);
assert.deepEqual(faults, [true, true, true, true]);
const cases = z
  .array(
    z.tuple([
      z.enum([
        "approved",
        "cancelThenApprove",
        "foreignCancel",
        "cancelWhileReading",
        "replacement",
      ]),
      z.enum(["success", "cancelled", "changed"]),
    ]),
  )
  .parse(
    JSON.parse(
      quintLines(`${source}::KubernetesPods`, "replayCases").join("\n"),
    ),
  );
assert.equal(cases.length, 5);

const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-model-"));
try {
  let approval = deferred<boolean>();
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    () => approval.promise,
  );
  const session = "orders";
  service.store.add({
    id: session,
    name: session,
    cwd: root,
    repo: root,
    base: "main",
    state: "ready",
    archived: 0,
  });
  let holdStatus = false;
  let replacing = false;
  let responseStarted = deferred<void>();
  let requests = 0;
  const api = await fixtureKubernetes(root, (request, response) => {
    requests++;
    if (holdStatus) {
      response.write("{");
      responseStarted.resolve();
    } else if (request.url === fixturePodPath) {
      response.end(
        JSON.stringify(
          replacing
            ? {
                ...fixturePod,
                metadata: { ...fixturePod.metadata, uid: "replacement" },
              }
            : fixturePod,
        ),
      );
    } else
      response
        .writeHead(200, { "content-type": "text/plain" })
        .end("cluster log fixture");
  });
  try {
    const target = {
      server: api.server,
      namespace: "payments",
      pod: "receipts-7",
      token: "",
      ca: api.ca,
    };
    for (const [operation, expected] of cases) {
      approval = deferred<boolean>();
      responseStarted = deferred<void>();
      holdStatus = operation === "cancelWhileReading";
      replacing = operation === "replacement";
      const id = randomUUID();
      const count = requests;
      const result = replacing
        ? service.api.kubernetesPodLogs(session, id, target, {
            uid: fixturePod.metadata.uid,
            container: "api",
            kind: "default",
          })
        : service.api.kubernetesPodStatus(session, id, target);
      if (operation === "cancelThenApprove")
        service.api.kubernetesCancel(session, id);
      if (operation === "foreignCancel")
        service.api.kubernetesCancel("another-session", id);
      approval.resolve(true);
      if (holdStatus) {
        await responseStarted.promise;
        service.api.kubernetesCancel(session, id);
      }
      assert.equal((await result).kind, expected, operation);
      assert.equal(
        requests - count,
        operation === "cancelThenApprove" ? 0 : 1,
        operation,
      );
    }
  } finally {
    await api.close();
    await service.shutdown();
    service.store.db.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
logger.info(
  "KubernetesPods の全5状態（生成14、深さ3）、4種類の故障と5履歴を検査",
);
