import { markdown } from "./bundled.ts";
import type { Plugin, PluginInput } from "./sdk/manifest.ts";
import { tr } from "../../shared/ja.ts";
import type { Installed } from "./installation.ts";
import {
  runIsolatedTextWorker,
  type WorkerFailure,
} from "../../shared/isolatedTextWorker.ts";
export type PluginContext = Omit<PluginInput, "command" | "settings">;

export async function checkStartup(plugin: Plugin, signal: AbortSignal) {
  const result = await runIsolatedTextWorker(
    { source: plugin.source, validate: true },
    signal,
    pluginFailure,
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
  return runIsolatedTextWorker(
    {
      source: plugin.source,
      validate: false,
      input,
      resultLimit: plugin === markdown ? input.document?.length : undefined,
    },
    signal,
    pluginFailure,
  );
}

function pluginFailure(failure: WorkerFailure) {
  return {
    failed: tr("プラグインの実行に失敗しました。", "Plugin execution failed."),
    timeout: tr("制限時間を超えました。", "Plugin timed out."),
    limit: tr(
      "プラグインの出力が上限を超えました。",
      "Plugin output exceeded the limit.",
    ),
  }[failure];
}
