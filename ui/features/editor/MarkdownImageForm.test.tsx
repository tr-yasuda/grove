// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownImageForm } from "./MarkdownImageForm.tsx";

afterEach(cleanup);

const insert = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "挿入" });
const alternateText = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "代替テキスト" });
const imageTitle = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "タイトル（任意）" });
const imageSearch = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "画像を検索" });

it("作業ツリーの画像を選び、代替テキストと任意のタイトルを渡せる", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(
    <MarkdownImageForm
      files={["docs/構成図.PNG"]}
      initialAlt="構成"
      busy={false}
      submit={submit}
    />,
  );
  expect(alternateText().value).toBe("構成");
  expect(insert().disabled).toBe(true);
  await user.click(screen.getByRole("radio", { name: "docs/構成図.PNG" }));
  await user.type(alternateText(), "図");
  await user.type(imageTitle(), "参考");
  await user.click(insert());
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    imagePath: "docs/構成図.PNG",
    alt: "構成図",
    title: "参考",
  });
});

it("最初の50件にない画像も絞り込み、キーボードで選べる", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(
    <MarkdownImageForm
      files={[
        ...Array.from({ length: 50 }, (_, index) => `screenshots/${index}.gif`),
        "assets/diagram.WebP",
        "assets/diagram.svg",
        "assets/diagram.png.txt",
      ]}
      initialAlt=""
      busy={false}
      submit={submit}
    />,
  );
  expect(screen.getAllByRole("radio")).toHaveLength(50);
  expect(
    screen.queryByRole("radio", { name: "assets/diagram.WebP" }),
  ).toBeNull();
  await user.type(imageSearch(), "ASSETS/DIAGRAM");
  expect(screen.getAllByRole("radio")).toHaveLength(1);
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("radio", { name: "assets/diagram.WebP" }),
  );
  await user.keyboard(" ");
  await user.tab();
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(insert());
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    imagePath: "assets/diagram.WebP",
    alt: "",
    title: "",
  });
});

it("一覧更新で順番だけ変わると選択を保ち、画像が消えたら別の画像を選ばない", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  const form = (files: string[]) => (
    <MarkdownImageForm
      files={files}
      initialAlt="下書き"
      busy={false}
      submit={submit}
    />
  );
  const original = "assets/selected.jpg";
  const remaining = "assets/other.ico";
  const { rerender } = render(form([original, remaining]));
  await user.click(screen.getByRole("radio", { name: original }));
  rerender(form([remaining, original]));
  expect(
    screen.getByRole<HTMLInputElement>("radio", { name: original }).checked,
  ).toBe(true);
  rerender(form([remaining]));
  expect(
    screen.getByRole<HTMLInputElement>("radio", { name: remaining }).checked,
  ).toBe(false);
  expect(insert().disabled).toBe(true);
  await user.click(insert());
  expect(submit).not.toHaveBeenCalled();
  rerender(form([remaining, original]));
  expect(insert().disabled).toBe(true);
  expect(alternateText().value).toBe("下書き");
});

it("複数行を貼り付けると、置き換えた部分の改行を空白にする", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(
    <MarkdownImageForm
      files={["diagram.jpeg"]}
      initialAlt="前削除後"
      busy={false}
      submit={submit}
    />,
  );
  await user.click(screen.getByRole("radio", { name: "diagram.jpeg" }));
  await user.click(alternateText());
  alternateText().setSelectionRange(1, 3);
  await user.paste("一行\r\n二行\r三行\n四行");
  await user.keyboard("!");
  expect(alternateText().value).toBe("前一行 二行 三行 四行!後");
  await user.click(imageTitle());
  await user.paste("line 1\nline 2");
  await user.click(insert());
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    imagePath: "diagram.jpeg",
    alt: "前一行 二行 三行 四行!後",
    title: "line 1 line 2",
  });
});

it("IME の変換確定や取り消しで挿入したりダイアログを閉じたりしない", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  const dialogKey = vi.fn();
  render(
    <dialog open onKeyDown={dialogKey}>
      <MarkdownImageForm
        files={["diagram.png"]}
        initialAlt="図"
        busy={false}
        submit={submit}
      />
    </dialog>,
  );
  await user.click(screen.getByRole("radio", { name: "diagram.png" }));
  await user.click(alternateText());
  expect(
    fireEvent.keyDown(alternateText(), { key: "Enter", isComposing: true }),
  ).toBe(false);
  expect(
    fireEvent.keyDown(alternateText(), { key: "Escape", keyCode: 229 }),
  ).toBe(false);
  fireEvent.compositionStart(alternateText());
  expect(fireEvent.keyDown(alternateText(), { key: "Enter" })).toBe(false);
  expect(fireEvent.keyDown(alternateText(), { key: "Escape" })).toBe(false);
  await user.keyboard("{Enter}");
  expect(dialogKey).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.compositionEnd(alternateText());
  await user.click(insert());
  expect(submit).toHaveBeenCalledOnce();
});

it("挿入の確認中は再送を防ぎ、キャンセルを受け付ける", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  const cancel = vi.fn();
  const form = (busy: boolean) => (
    <MarkdownImageForm
      files={["diagram.png"]}
      initialAlt="図"
      busy={busy}
      submit={submit}
      cancel={cancel}
    />
  );
  const { rerender } = render(form(false));
  await user.click(screen.getByRole("radio", { name: "diagram.png" }));
  await user.click(insert());
  rerender(form(true));
  await user.click(insert());
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(submit).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

it("空の作業ツリーと検索に一致しない場合を区別して検索をやり直せる", async () => {
  const user = userEvent.setup();
  render(
    <MarkdownImageForm
      files={["docs/about.md"]}
      initialAlt=""
      busy={false}
      submit={vi.fn()}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("作業ツリー");
  await user.click(imageSearch());
  await user.paste("plan\nchart");
  expect(imageSearch().value).toBe("plan chart");
  expect(screen.getByRole("status").textContent).toContain("一致する画像");
  expect(insert().disabled).toBe(true);
});
