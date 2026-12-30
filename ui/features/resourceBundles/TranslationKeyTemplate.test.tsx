// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { parseProperties } from "../../../src/modules/resourceBundles/properties.ts";
import { deferred } from "../../../test/deferred.ts";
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
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "キーをコピー" }));
    await screen.findByText("選択したテキストを Ctrl/Cmd+C でコピーできます。");
    expect(status.textContent).toBe(
      "キーを選択しました。 選択したテキストを Ctrl/Cmd+C でコピーできます。",
    );
    const field = screen.getByRole("textbox", {
      name: "追記するキー",
    }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(clipboard.writeText).toHaveBeenCalledWith("a\\ b=");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    expect(screen.getByRole("status")).toBe(status);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("コピーの拒否が遅れて届くとフォーカスを保って再試行を案内する", async () => {
  const pendingCopy = deferred<void>();
  const clipboard = {
    writeText: vi.fn(async () => {
      await pendingCopy.promise;
      throw Error("denied");
    }),
  };
  vi.stubGlobal("navigator", { clipboard });
  try {
    render(
      <TranslationKeyTemplate
        translationKey="a b"
        openLocale={{ name: "labels_fr.properties", open: vi.fn() }}
      />,
    );
    const copy = screen.getByRole("button", { name: "キーをコピー" });
    copy.focus();
    fireEvent.click(copy);
    const open = screen.getByRole("button", {
      name: "labels_fr.properties を開く",
    });
    open.focus();
    await act(() => pendingCopy.resolve());
    expect(document.activeElement).toBe(open);
    const failure = screen.getByText(
      "コピーできませんでした。もう一度コピーボタンを押してください。",
    );
    expect(screen.getByRole("status").contains(failure)).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "コピー失敗の通知を閉じる" }),
    );
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(copy);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("デスクトップでは最初からショートカットを示し、キー全体を選択する", () => {
  const clipboard = { writeText: vi.fn().mockRejectedValue(Error("denied")) };
  vi.stubGlobal("navigator", {
    userAgent: "Chromium Electron/45.8.2",
    clipboard,
  });
  try {
    render(<TranslationKeyTemplate translationKey="a b" />);
    const select = screen.getByRole("button", { name: "キーを選択" });
    const hint = screen.getByRole("status");
    expect(hint.textContent).toBe(
      "選択したテキストを Ctrl/Cmd+C でコピーできます。",
    );
    expect(select.getAttribute("aria-describedby")).toBe(hint.id);
    fireEvent.click(select);
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "追記するキー",
    });
    expect(document.activeElement).toBe(field);
    expect(
      field.value.slice(field.selectionStart ?? -1, field.selectionEnd ?? -1),
    ).toBe("a\\ b=");
    expect(clipboard.writeText).not.toHaveBeenCalled();
    field.setSelectionRange(0, 0);
    fireEvent(field, new Event("selectionchange"));
    expect(hint.textContent).toBe(
      "選択したテキストを Ctrl/Cmd+C でコピーできます。",
    );
    fireEvent.click(select);
    expect(hint.textContent).toContain("キーを選択しました。");
    act(() => select.focus());
    expect(hint.textContent).toBe(
      "選択したテキストを Ctrl/Cmd+C でコピーできます。",
    );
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
