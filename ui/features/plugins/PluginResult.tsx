import { useState, useEffect } from "react";
import type { Installed } from "./installation.ts";
import { execute, type PluginContext } from "./runtime.ts";
import { tr } from "../../shared/ja.ts";
export type Invocation = {
  entry: Installed;
  command: string;
  context: PluginContext;
  comparisonKey: string;
};
export function PluginResult({ request }: { request: Invocation }) {
  const [output, setOutput] = useState(tr("実行中…", "Running…"));
  useEffect(() => {
    const controller = new AbortController();
    void execute(
      request.entry,
      request.command,
      request.context,
      controller.signal,
    ).then(setOutput, (error: Error) => setOutput(error.message));
    return () => controller.abort();
  }, [request]);
  return (
    <section className="dialog">
      <h3>
        {request.entry.plugin.name} · {request.entry.plugin.version} ·{" "}
        {request.command}
      </h3>
      <output className="block whitespace-pre-wrap wrap-anywhere">
        {output}
      </output>
    </section>
  );
}
