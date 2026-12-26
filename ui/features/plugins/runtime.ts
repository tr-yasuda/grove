import { markdown } from "./bundled.ts";
import type { Plugin, PluginInput } from "./sdk/manifest.ts";
import { tr } from "../../shared/ja.ts";
import type { Installed } from "./installation.ts";
const EXECUTION_MS = 5000;
export type PluginContext = Omit<PluginInput, "command" | "settings">;

export async function checkStartup(plugin: Plugin, signal: AbortSignal) {
  const result = await runWorker(
    { source: plugin.source, validate: true },
    signal,
  );
  if (result !== "ok")
    throw Error(tr("起動確認に失敗しました。", "Startup check failed."));
}

export function execute(
  { plugin, settings }: Installed,
  command: string,
  context: PluginContext,
  signal: AbortSignal,
) {
  const input: PluginInput = {
    command,
    settings: Object.fromEntries(
      plugin.settings.map(({ id, initial }) => [id, settings[id] ?? initial]),
    ),
    ...Object.fromEntries(
      plugin.permissions.map((permission) => [permission, context[permission]]),
    ),
  };
  return runWorker(
    {
      source: plugin.source,
      validate: false,
      input,
      resultLimit: plugin === markdown ? input.document?.length : undefined,
    },
    signal,
  );
}

type WorkerRequest =
  | { source: string; validate: true }
  | {
      source: string;
      validate: false;
      input: PluginInput;
      resultLimit?: number;
    };

function runWorker(request: WorkerRequest, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.sandbox.add("allow-scripts");
    frame.src = "./plugin.html";
    const channel = new MessageChannel();
    const fail = () =>
      rejectWith(
        tr("プラグインの実行に失敗しました。", "Plugin execution failed."),
      );
    const timer = setTimeout(
      () => rejectWith(tr("制限時間を超えました。", "Plugin timed out.")),
      EXECUTION_MS,
    );
    function rejectWith(message: string) {
      cleanup();
      reject(Error(message));
    }
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      channel.port1.close();
      frame.remove();
    }
    signal.addEventListener("abort", fail, { once: true });
    channel.port1.onmessage = ({ data }) => {
      if (data === false)
        return rejectWith(
          tr(
            "プラグインの出力が上限を超えました。",
            "Plugin output exceeded the limit.",
          ),
        );
      if (typeof data !== "string") return fail();
      cleanup();
      resolve(data);
    };
    frame.onload = () =>
      frame.contentWindow?.postMessage(request, "*", [channel.port2]);
    document.body.append(frame);
  });
}
