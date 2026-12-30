import { useId, useRef, useState } from "react";
import { ja, tr } from "../../shared/ja.ts";
import type { shortcuts } from "./keyboard.ts";
import {
  presetShortcutStatus,
  shortcutPresets,
  type ShortcutAlias,
} from "./keyPresets.ts";

type Props = {
  bindings: typeof shortcuts;
  aliases: readonly ShortcutAlias[];
  save: (aliases: readonly ShortcutAlias[]) => boolean;
};

export function KeyboardPresets({ bindings, aliases, save }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const heading = useRef<HTMLLegendElement>(null);
  const id = useId();
  const presets = shortcutPresets.map((preset) => ({
    ...preset,
    state: presetShortcutStatus(preset, bindings, aliases),
  }));
  const pending = presets.filter(({ binding }) => selected.includes(binding));

  function saveAliases(next: readonly ShortcutAlias[]) {
    const saved = save(next);
    setSaveFailed(!saved);
    if (saved) heading.current?.focus();
    return saved;
  }

  return (
    <fieldset className="my-3 min-w-0 rounded border border-grove-line p-3">
      <legend
        className="px-1 font-medium focus-visible:outline focus-visible:outline-grove-green"
        tabIndex={-1}
        ref={heading}
      >
        {tr("他の IDE のショートカット", "Shortcuts from other IDEs")}
      </legend>
      <p>
        {tr(
          "現在のキーと併用するショートカットを選びます。",
          "Select shortcuts to use alongside your current keys.",
        )}
      </p>
      <ul className="my-3 list-none divide-y divide-grove-line p-0">
        {presets.map(({ action, binding, source, state }, index) => {
          const checked = selected.includes(binding);
          const descriptionId = `${id}-${index}`;
          const currentKeys = [
            bindings[action],
            ...aliases
              .filter((alias) => alias.action === action)
              .map((alias) => alias.binding),
          ].filter(Boolean);
          const conflictLabel =
            state.status === "conflict" ? ja(state.action) : "";
          return (
            <li key={binding} className="grid gap-1 py-2 first:pt-0 last:pb-0">
              <label className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <input
                  type="checkbox"
                  className="m-0 w-auto shrink-0 accent-grove-green"
                  checked={checked || state.status === "added"}
                  disabled={!checked && state.status !== "available"}
                  aria-describedby={descriptionId}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((current) =>
                      checked
                        ? [...current, binding]
                        : current.filter((key) => key !== binding),
                    );
                  }}
                />
                <span>{ja(action)}</span>
                <kbd>{binding}</kbd>
              </label>
              <div
                id={descriptionId}
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-xs text-grove-dim"
              >
                <span>{source}</span>
                <span className="inline-flex flex-wrap items-center gap-1">
                  <span>{tr("現在のキー", "Current keys")}</span>
                  {currentKeys.length
                    ? currentKeys.map((key) => (
                        <kbd key={key} className="ml-0">
                          {key}
                        </kbd>
                      ))
                    : tr("未設定", "Unassigned")}
                </span>
                {state.status === "primary" && (
                  <span>{tr("設定済み", "Already assigned")}</span>
                )}
                {state.status === "conflict" && (
                  <span className="text-amber-200">
                    {tr(
                      `${conflictLabel}に割り当て済み`,
                      `Assigned to ${conflictLabel}`,
                    )}
                  </span>
                )}
                {state.status === "added" && (
                  <button
                    type="button"
                    aria-label={tr(
                      `${ja(action)} ${binding} を解除`,
                      `Remove ${ja(action)} ${binding}`,
                    )}
                    onClick={() =>
                      saveAliases(
                        aliases.filter((alias) => alias.binding !== binding),
                      )
                    }
                  >
                    {tr("追加を解除", "Remove shortcut")}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="max-w-full rounded border border-grove-line bg-grove-sel whitespace-normal text-grove-green"
        disabled={
          pending.length === 0 ||
          pending.some(({ state }) => state.status !== "available")
        }
        onClick={() => {
          if (
            saveAliases([
              ...aliases,
              ...pending.map(({ action, binding }) => ({ action, binding })),
            ])
          )
            setSelected([]);
        }}
      >
        {tr("選んだショートカットを追加", "Add selected shortcuts")}
      </button>
      {saveFailed && (
        <div role="alert" className="mt-2 text-amber-200">
          {tr(
            "ショートカットを保存できませんでした。空き容量と権限を確認して、もう一度お試しください。",
            "Couldn't save shortcuts. Check storage space and permissions, then try again.",
          )}
        </div>
      )}
    </fieldset>
  );
}
