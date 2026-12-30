import { useRef } from "react";
import { CopyTextAction } from "../../shared/CopyTextAction.tsx";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";

const whitespaceEscapes: Readonly<Record<string, string>> = {
  "\t": "\\t",
  "\n": "\\n",
  "\r": "\\r",
  "\f": "\\f",
};

export function propertyKeyTemplate(key: string) {
  return `${key.replace(/[\s\S]/g, (char) => {
    if (whitespaceEscapes[char]) return whitespaceEscapes[char];
    const unit = char.charCodeAt(0);
    if (unit < 0x20 || unit >= 0x7f)
      return "\\u" + unit.toString(16).padStart(4, "0");
    return "\\ :=#!".includes(char) ? "\\" + char : char;
  })}=`;
}

export function TranslationKeyTemplate({
  translationKey,
  openLocale,
}: {
  translationKey: string;
  openLocale?: { name: string; open: () => void };
}) {
  const input = useRef<HTMLInputElement>(null);
  const template = propertyKeyTemplate(translationKey);

  return (
    <div className="flex flex-wrap items-end gap-2 text-xs">
      <label className="grid min-w-0 gap-1">
        {tr("追記するキー", "Key to add")}
        <input
          ref={input}
          className="m-0! w-52 max-w-full font-mono"
          value={template}
          readOnly
        />
      </label>
      <CopyTextAction
        key={template}
        className={editorAction}
        text={template}
        field={input}
        copyLabel={tr("キーをコピー", "Copy key")}
        selectLabel={tr("キーを選択", "Select key")}
        copiedMessage={tr("キーをコピーしました。", "Copied the key.")}
        selectedMessage={tr("キーを選択しました。", "Key selected.")}
      />
      {openLocale && (
        <button
          type="button"
          className={`${editorAction} max-w-full wrap-anywhere`}
          onClick={openLocale.open}
        >
          {tr(`${openLocale.name} を開く`, `Open ${openLocale.name}`)}
        </button>
      )}
    </div>
  );
}
