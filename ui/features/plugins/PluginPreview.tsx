import { lazy, Suspense, useEffect, useState } from "react";
import type { Installed } from "./installation.ts";
import { execute } from "./runtime.ts";
import { tr } from "../../shared/ja.ts";

const DocumentPreview = lazy(() => import("../preview/Preview.tsx"));
export function PluginPreview({
  entry,
  text,
}: {
  entry: Installed;
  text: string;
}) {
  const [result, setResult] = useState<{ markdown?: string; error?: string }>(
    {},
  );
  useEffect(() => {
    const controller = new AbortController();
    void execute(entry, "preview", { document: text }, controller.signal).then(
      (markdown) => {
        if (!controller.signal.aborted) setResult({ markdown });
      },
      (error: Error) => {
        if (!controller.signal.aborted) setResult({ error: error.message });
      },
    );
    return () => controller.abort();
  }, [entry, text]);
  if (result.markdown === undefined)
    return <output>{result.error ?? tr("読み込み中…", "Loading…")}</output>;
  return (
    <Suspense>
      <DocumentPreview sql={false} text={result.markdown} />
    </Suspense>
  );
}
