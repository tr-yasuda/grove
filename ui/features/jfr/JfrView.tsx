import { lazy, Suspense, type ComponentProps } from "react";
import { tr } from "../../shared/ja.ts";
import type JfrInspector from "./JfrInspector.tsx";

function LoadFailure() {
  return (
    <p role="alert" className="p-4 text-sm text-[#d8c4a4]">
      {tr(
        "JFR の画面を読み込めませんでした。Grove を起動し直すと再試行できます。",
        "Could not load the JFR view. Restart Grove to try again.",
      )}
    </p>
  );
}

const Inspector = lazy(() =>
  import("./JfrInspector.tsx").catch(() => ({ default: LoadFailure })),
);

export function JfrView(props: ComponentProps<typeof JfrInspector>) {
  return (
    <Suspense
      fallback={
        <output className="block p-4 text-sm text-[#a4b4aa]">
          {tr("JFR の画面を開いています…", "Opening the JFR view…")}
        </output>
      }
    >
      <Inspector key={JSON.stringify([props.session, props.path])} {...props} />
    </Suspense>
  );
}
