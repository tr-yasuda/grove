import { KeyboardPresets } from "./KeyboardPresets.tsx";
import type { ShortcutAlias } from "./keyPresets.ts";
import { TextMateSettings } from "./TextMateSettings.tsx";
import { useState } from "react";
import { english, ja, savedLocale, tr } from "../../shared/ja.ts";
import { storeWithRecentFilesEviction } from "../../shared/reviewStorage.ts";
import {
  type Action,
  chord,
  editorCommand,
  isCompositionKey,
  shortcuts,
} from "./keyboard.ts";

type Props = {
  bindings: typeof shortcuts;
  presetAliases?: readonly ShortcutAlias[];
  bind: (value: typeof shortcuts, aliases: readonly ShortcutAlias[]) => boolean;
  dirty: boolean;
  hasOpenedTerminal?: boolean;
  fail: (message: string) => void;
};
export function Settings({
  bindings,
  presetAliases = [],
  bind,
  dirty,
  hasOpenedTerminal,
  fail,
}: Props) {
  const [locale, setLocale] = useState(savedLocale);
  const [presetResetCount, setPresetResetCount] = useState(0);

  function saveBindings(next: typeof shortcuts, aliases = presetAliases) {
    const saved = bind(next, aliases);
    fail(
      saved
        ? ""
        : tr(
            "ショートカットを保存できませんでした。空き容量と権限を確認してください。",
            "Couldn't save shortcuts. Check storage space and permissions.",
          ),
    );
    return saved;
  }
  return (
    <>
      <label className="bar">
        言語 / Language
        <select
          aria-label="言語 / Language"
          className="push"
          value={locale}
          onChange={(event) => {
            if (dirty && !hasOpenedTerminal) {
              fail(tr("先にファイルを保存してください", "Save the file first"));
              return;
            }
            const next = event.target.value === "en" ? "en" : "ja";
            try {
              storeWithRecentFilesEviction("grove.locale", next);
            } catch {
              fail(
                tr(
                  "言語設定を保存できませんでした。空き容量と権限を確認してください。",
                  "Couldn't save the language setting. Check storage space and permissions.",
                ),
              );
              return;
            }

            // 再読み込みで非表示の端末の出力購読が失われると、PTY が受信確認を待ち続ける。
            if (hasOpenedTerminal) {
              setLocale(next);
              return;
            }
            if (window.grove.reloadRenderer) {
              void window.grove.reloadRenderer().catch(() => {
                fail(
                  tr(
                    "画面を再読み込みできませんでした。",
                    "Couldn't reload the window.",
                  ),
                );
              });
            } else {
              location.reload();
            }
          }}
        >
          <option value="ja">日本語</option>
          <option value="en">English</option>
        </select>
      </label>
      {hasOpenedTerminal && (
        <output className="block">
          {locale === (english ? "en" : "ja")
            ? tr(
                "ターミナルを開いた後の言語変更は次回起動時に反映されます。",
                "After opening a terminal, language changes take effect the next time Grove starts.",
              )
            : tr(
                "言語設定を保存しました。次回起動時に反映されます。",
                "Language saved. The change takes effect the next time Grove starts.",
              )}
        </output>
      )}
      <TextMateSettings />
      <h4 className="mb-2 font-semibold">{ja("Key bindings")}</h4>
      <KeyboardPresets
        key={presetResetCount}
        bindings={bindings}
        aliases={presetAliases}
        save={(aliases) => {
          const saved = bind(bindings, aliases);
          if (saved) fail("");
          return saved;
        }}
      />
      {(Object.keys(bindings) as Action[]).map((action) => (
        <label className="bar" key={action}>
          {ja(action)}
          <input
            className="push"
            readOnly
            value={bindings[action]}
            placeholder={tr("未設定", "Unassigned")}
            onKeyDown={(event) => {
              if (isCompositionKey(event.nativeEvent) || event.repeat) return;
              if (event.key === "Tab" && event.ctrlKey) {
                event.preventDefault();
                fail(
                  tr(
                    "Ctrl+Tab と Ctrl+Shift+Tab はセッションの切り替えに使用します。",
                    "Ctrl+Tab and Ctrl+Shift+Tab switch sessions.",
                  ),
                );
                return;
              }

              if (
                ["Control", "Alt", "Meta", "Shift", "Tab", "Escape"].includes(
                  event.key,
                )
              )
                return;
              event.preventDefault();
              if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
              const newBinding = chord(event.nativeEvent);
              const reserved = editorCommand(newBinding);
              if (reserved) {
                fail(
                  reserved === "save"
                    ? tr(
                        "Ctrl+S はファイルの保存に使用します。",
                        "Ctrl+S saves the file.",
                      )
                    : tr(
                        "Alt+C は差分へのコメントに使用します。",
                        "Alt+C adds a diff comment.",
                      ),
                );
                return;
              }
              const conflict =
                (Object.keys(bindings) as Action[]).find(
                  (otherAction) =>
                    otherAction !== action &&
                    bindings[otherAction] === newBinding,
                ) ??
                presetAliases.find((alias) => alias.binding === newBinding)
                  ?.action;
              if (conflict) {
                fail(
                  tr("すでに割り当て済み　", "Already assigned to ") +
                    ja(conflict),
                );
                return;
              }
              saveBindings({ ...bindings, [action]: newBinding });
            }}
          />
        </label>
      ))}
      <button
        type="button"
        onClick={() => {
          if (saveBindings(shortcuts, []))
            setPresetResetCount((count) => count + 1);
        }}
      >
        {tr("初期設定に戻す", "Reset defaults")}
      </button>
    </>
  );
}
