import { useEffect, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

const BRANCH_HASH_LENGTH = 12;
function focusCompare(button: HTMLButtonElement | null) {
  const dialog = button?.closest("dialog");
  if (
    dialog &&
    (document.activeElement === dialog ||
      document.activeElement?.classList.contains("backdrop"))
  )
    button?.focus();
}
type Selection = { sessionId: string; name: string };
type ResolvedTip = Awaited<ReturnType<typeof call<"branch">>>;
type Lookup = Selection & ({ tip: ResolvedTip } | { error: string });

export function BranchComparison({
  sessionId,
  name,
  compare,
}: Selection & { compare: (tip: ResolvedTip & { name: string }) => void }) {
  const [lookup, setLookup] = useState<Lookup>();
  useEffect(() => {
    let current = true;
    void call("branch", sessionId, name)
      .then((tip) => {
        if (current) setLookup({ sessionId, name, tip });
      })
      .catch((error) => {
        if (current) setLookup({ sessionId, name, error: String(error) });
      });
    return () => {
      current = false;
    };
  }, [sessionId, name]);
  if (!lookup || lookup.sessionId !== sessionId || lookup.name !== name)
    return <output>{tr("ブランチを確認中…", "Checking branch…")}</output>;
  if ("error" in lookup) return <pre role="alert">{lookup.error}</pre>;
  const { tip } = lookup;
  return (
    <>
      <pre>
        {name} · {tip.hash.slice(0, BRANCH_HASH_LENGTH)}
        {"\n"}
        {tip.subject}
      </pre>
      <button
        ref={focusCompare}
        type="button"
        onClick={() => compare({ ...tip, name })}
      >
        {tr("作業ツリーと比較", "Compare with working tree")}
      </button>
    </>
  );
}
