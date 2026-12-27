import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { quintLines } from "./quintCli.ts";

const pair = z.tuple([z.boolean(), z.boolean()]);
const phase = z.tuple([
  z
    .tuple([
      z.tuple([z.boolean()]),
      z.tuple([z.boolean(), z.boolean(), z.boolean()]),
      pair,
      pair,
      pair,
      pair,
    ])
    .transform(([[second], visible, interrupted, pending, accepted, sent]) => ({
      active: second ? 1 : 0,
      visible,
      interrupted,
      pending,
      accepted,
      sent,
    })),
]);

export function recoveryObservations() {
  // Electron はテスト対象の UI を動かす。Quint には README で指定した Node.js を使う。
  const data = execFileSync("node", [fileURLToPath(import.meta.url)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
    timeout: 20_000,
  });
  const [[restored], [retried], [switched]] = z
    .tuple([phase, phase, phase])
    .parse(JSON.parse(data));
  return { restored, retried, switched };
}

if (import.meta.main) {
  const data = quintLines(
    "specs/Recovery.qnt::Recovery",
    'nativeCases(check("none").seen)',
  );
  process.stdout.write(data.join("\n"));
}
