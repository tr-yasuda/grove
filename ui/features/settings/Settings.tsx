import { english, ja, tr } from "../../shared/ja.ts";
import {
  type Action,
  chord,
  editorCommand,
  isCompositionKey,
  shortcuts,
} from "./keyboard.ts";

type Props = {
  bindings: typeof shortcuts;
  bind: (value: typeof shortcuts) => void;
  dirty: boolean;
  fail: (message: string) => void;
};
export function Settings({ bindings, bind, dirty, fail }: Props) {
  return (
    <>
      <label className="bar">
        言語 / Language
        <select
          aria-label="言語 / Language"
          className="push"
          value={english ? "en" : "ja"}
          onChange={(event) => {
            if (dirty) {
              fail(tr("先にファイルを保存してください", "Save the file first"));
              return;
            }
            try {
              localStorage.setItem("grove.locale", event.target.value);
            } catch {
              fail(
                tr(
                  "言語設定を保存できませんでした。空き容量と権限を確認してください。",
                  "Couldn't save the language setting. Check storage space and permissions.",
                ),
              );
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
      {(Object.keys(bindings) as Action[]).map((action) => (
        <label className="bar" key={action}>
          {ja(action)}
          <input
            className="push"
            readOnly
            value={bindings[action]}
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
              const conflict = (Object.keys(bindings) as Action[]).find(
                (otherAction) =>
                  otherAction !== action &&
                  bindings[otherAction] === newBinding,
              );
              if (conflict) {
                fail(
                  tr("すでに割り当て済み　", "Already assigned to ") +
                    ja(conflict),
                );
                return;
              }
              fail("");
              bind({ ...bindings, [action]: newBinding });
            }}
          />
        </label>
      ))}
      <button
        type="button"
        onClick={() => {
          bind(shortcuts);
          fail("");
        }}
      >
        {tr("初期設定に戻す", "Reset defaults")}
      </button>
    </>
  );
}
