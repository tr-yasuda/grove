import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";

export type RefChoice = { value: string; oid: string };
export function revisionSelection(choice: RefChoice) {
  return choice.value === "oid" ? choice.oid.trim() : choice.value;
}

const fieldStyle =
  "w-full max-w-full min-w-0 rounded border border-grove-line bg-grove-dark p-1.5";
const refGroups = [
  ["refs/heads/", tr("ローカルブランチ", "Local branches")],
  ["refs/remotes/", tr("リモート追跡ブランチ", "Remote-tracking branches")],
  ["refs/tags/", tr("タグ", "Tags")],
];

export function RevisionChoice({
  label,
  oidLabel,
  choice,
  setChoice,
  refs,
  pending,
}: {
  label: string;
  oidLabel: string;
  choice: RefChoice;
  setChoice: (choice: RefChoice) => void;
  refs?: string[];
  pending: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <label className="grid min-w-0 gap-1">
        <span>{label}</span>
        <select
          className={fieldStyle}
          disabled={pending}
          value={choice.value}
          onChange={(event) =>
            setChoice({ ...choice, value: event.target.value })
          }
        >
          <option value="oid">{tr("コミット ID", "Commit ID")}</option>
          <option value="HEAD">
            {tr("セッションの HEAD", "Session HEAD")}
          </option>
          {refGroups.map(([prefix, groupLabel]) => {
            const options =
              refs?.filter((name) => name.startsWith(prefix)) ?? [];
            if (
              choice.value.startsWith(prefix) &&
              !options.includes(choice.value)
            )
              options.push(choice.value);
            return options.length ? (
              <optgroup key={prefix} label={groupLabel}>
                {options.map((name) => (
                  <option key={name} value={name}>
                    {name.slice(prefix.length)}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>
      {choice.value === "oid" && (
        <input
          aria-label={oidLabel}
          className="m-0 min-w-0 rounded font-mono"
          spellCheck={false}
          autoComplete="off"
          disabled={pending}
          value={choice.oid}
          onKeyDown={(event) => {
            if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
              event.preventDefault();
          }}
          onChange={(event) =>
            setChoice({ ...choice, oid: event.target.value })
          }
        />
      )}
    </div>
  );
}
