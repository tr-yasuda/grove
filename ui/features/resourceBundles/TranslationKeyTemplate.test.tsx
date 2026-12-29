// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { parseProperties } from "../../../src/modules/resourceBundles/properties.ts";
import {
  propertyKeyTemplate,
  TranslationKeyTemplate,
} from "./TranslationKeyTemplate.tsx";

afterEach(cleanup);

test("空キー、制御文字、サロゲート、区切り、エスケープ対象をプロパティ形式に変換する", () => {
  expect(propertyKeyTemplate("")).toBe("=");
  expect(propertyKeyTemplate(" #!:=\\\n\r\f\t\x00\x85\u2028\ud800🍵")).toBe(
    "\\ \\#\\!\\:\\=\\\\\\n\\r\\f\\t\\u0000\\u0085\\u2028\\ud800\\ud83c\\udf75=",
  );
});

test("日本語と絵文字のキーを ISO-8859-1 で保存しても同じキーになる", () => {
  const key = "日🍵";
  const template = propertyKeyTemplate(key);
  expect(template).toBe("\\u65e5\\ud83c\\udf75=");
  expect([...template].every((char) => char.charCodeAt(0) < 0x80)).toBe(true);
  expect(
    parseProperties(template + "Français")
      .get(key)
      ?.at(0)?.value,
  ).toBe("Français");
});

test("キーをコピーできない場合も選択されたテンプレートを手動でコピーできる", async () => {
  const clipboard = { writeText: vi.fn().mockRejectedValue(Error("denied")) };
  vi.stubGlobal("navigator", { clipboard });
  try {
    render(<TranslationKeyTemplate translationKey="a b" />);
    fireEvent.click(screen.getByRole("button", { name: "キーをコピー" }));
    await screen.findByText("選択したキーをコピーしてください。");
    const field = screen.getByRole("textbox", {
      name: "追記するキー",
    }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(clipboard.writeText).toHaveBeenCalledWith("a\\ b=");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("明示操作だけでクリップボードを更新し、ファイルを開く", async () => {
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
  const open = vi.fn();
  vi.stubGlobal("navigator", { clipboard });
  try {
    render(
      <TranslationKeyTemplate
        translationKey="title"
        openLocale={{ name: "labels_fr.properties", open }}
      />,
    );
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "キーをコピー" }));
    await screen.findByText("キーをコピーしました。");
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("title=");
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "labels_fr.properties を開く" }),
    );
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
