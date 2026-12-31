import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { tr } from "../../shared/ja.ts";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
import { captureMarkdownReadingPosition } from "./markdownReadingPosition.ts";

const PREFERENCE_KEY = "grove.markdownPreview.textSize";
const TEXT_SIZES = [12, 14, 16, 18, 20, 24, 28] as const;
export const DEFAULT_MARKDOWN_TEXT_SIZE = 14;
type TextSize = (typeof TEXT_SIZES)[number];

export function useMarkdownTextSize(panel: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<TextSize>(() => {
    const saved = readPreference(PREFERENCE_KEY);
    return (
      TEXT_SIZES.find((size) => size === saved) ?? DEFAULT_MARKDOWN_TEXT_SIZE
    );
  });

  const restorePosition = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    restorePosition.current?.();
    restorePosition.current = undefined;
  }, [size]);

  function changeSize(value: string) {
    const next = TEXT_SIZES.find((size) => String(size) === value);
    if (next === undefined || next === size) return;
    if (panel.current)
      restorePosition.current = captureMarkdownReadingPosition(panel.current);
    setSize(next);
    writePreference(PREFERENCE_KEY, next);
  }

  return [size, changeSize] as const;
}

export function MarkdownTextSizeSelect({
  size,
  changeSize,
}: {
  size: TextSize;
  changeSize: (value: string) => void;
}) {
  return (
    <label className="flex min-h-7 w-fit items-center gap-1.5 whitespace-nowrap text-xs text-[#c3d2cb]">
      {tr("文字サイズ", "Text size")}
      <select
        className="max-w-none cursor-pointer"
        value={size}
        onChange={(event) => changeSize(event.currentTarget.value)}
      >
        {TEXT_SIZES.map((size) => (
          <option key={size} value={size}>
            {size} px
          </option>
        ))}
      </select>
    </label>
  );
}
