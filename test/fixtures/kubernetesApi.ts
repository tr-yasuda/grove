import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { join } from "node:path";

export const fixturePodPath = "/api/v1/namespaces/payments/pods/receipts-7";
export const fixturePod = {
  kind: "Pod",
  apiVersion: "v1",
  metadata: {
    namespace: "payments",
    name: "receipts-7",
    uid: "pod-receipts-fixture",
  },
  spec: {
    containers: [{ name: "api" }, { name: "metrics" }],
    initContainers: [{ name: "migrate" }],
    ephemeralContainers: [{ name: "debugger" }],
  },
  status: {
    phase: "Running",
    containerStatuses: [
      { name: "api", ready: true, restartCount: 2, state: { running: {} } },
      {
        name: "metrics",
        ready: false,
        restartCount: 1,
        state: { waiting: { reason: "CrashLoopBackOff" } },
      },
    ],
    initContainerStatuses: [
      {
        name: "migrate",
        ready: true,
        restartCount: 0,
        state: { terminated: {} },
      },
    ],
  },
};
export async function fixtureKubernetes(
  directory: string,
  handler: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const key = join(directory, "fixture-tls.key");
  const cert = join(directory, "fixture-tls.pem");
  const config = join(directory, "fixture-tls.cnf");
  writeFileSync(
    config,
    "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=Loopback Kubernetes fixture\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:true\n",
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
      "-config",
      config,
    ],
    { stdio: "ignore" },
  );
  const ca = readFileSync(cert, "utf8");
  const server = createServer({ key: readFileSync(key), cert: ca }, handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("試験サーバーを起動できません。");
  return {
    server: `https://127.0.0.1:${address.port}`,
    ca,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
