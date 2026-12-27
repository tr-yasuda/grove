// @vitest-environment jsdom
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitReadLocalText } from "../../../src/modules/git/cli.ts";
import type { BundleRequest } from "../../../src/modules/resourceBundles/contracts.ts";
import { resourceBundleReport } from "../../../src/modules/resourceBundles/report.ts";
import { deferred } from "../../../test/deferred.ts";
import { ResourceBundles } from "./ResourceBundles.tsx";

const path = "messages.properties";
let cwd: string;
beforeEach(async () => {
  cwd = await realpath(await mkdtemp(join(tmpdir(), "grove-bundle-dialog-")));
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  const close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
  });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: showModal },
    close: { configurable: true, value: close },
  });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  await rm(cwd, { recursive: true, force: true });
});

function write(name: string, text: string | Uint8Array) {
  return writeFile(join(cwd, name), text);
}

function setup(review?: BundleRequest["review"]) {
  const invoke = vi.fn(
    async (method: string, session: string, request: BundleRequest) => {
      expect(method).toBe("resourceBundle");
      expect(session).toBe("translation");
      return resourceBundleReport(cwd, request);
    },
  );
  vi.stubGlobal("grove", { invoke });
  const openLocation =
    vi.fn<React.ComponentProps<typeof ResourceBundles>["openLocation"]>();
  openLocation.mockResolvedValue(true);
  const view = render(
    <ResourceBundles
      session="translation"
      path={path}
      review={review}
      openLocation={openLocation}
    />,
  );
  const user = userEvent.setup();
  async function open() {
    await user.click(screen.getByRole("button", { name: "翻訳差分" }));
    return within(screen.getByRole("dialog", { name: "翻訳差分" }));
  }
  return { user, open, openLocation, invoke, view };
}

it("候補順で採用される文を明示定義と区別し、重複した定義の各ページを開ける", async () => {
  await Promise.all([
    write(path, "baseOnly=原文\nwelcome=Welcome\n"),
    write("messages_zh_TW.properties", "welcome=台灣\nextra=\n=空のキーの値\n"),
    write(
      "messages_zh_Hant.properties",
      Array.from(
        { length: 7 },
        (_, index) => `welcome=候補 ${index + 1}\n`,
      ).join(""),
    ),
    write("messages_zh.properties", "welcome=古い候補\nwelcome=別の候補\n"),
  ]);
  const { user, open, openLocation } = setup();
  const dialog = await open();
  await user.selectOptions(
    await dialog.findByRole("combobox", { name: "ロケール" }),
    "zh_TW",
  );
  const welcome = within(await dialog.findByRole("row", { name: /welcome/ }));
  expect(welcome.getByText("候補から継承")).toBeTruthy();
  expect(welcome.getByText("候補 7")).toBeTruthy();
  expect(welcome.getByText("明示定義・候補順では使われない")).toBeTruthy();
  expect(welcome.getByText("台灣")).toBeTruthy();
  expect(welcome.getByText("重複 7 件")).toBeTruthy();
  expect(welcome.getByText("重複 2 件")).toBeTruthy();
  expect(dialog.getByText("訳なし・基準文を使用")).toBeTruthy();
  const extra = within(dialog.getByRole("row", { name: /extra/ }));
  expect(extra.getByText("ロケール側のみ")).toBeTruthy();
  expect(extra.getByText("空値")).toBeTruthy();
  expect(dialog.getByRole("rowheader", { name: "（空のキー）" })).toBeTruthy();
  expect(
    welcome.queryByRole("button", {
      name: "messages_zh_Hant.properties · 1 行",
    }),
  ).toBeNull();
  expect(
    welcome.getByRole<HTMLButtonElement>("button", { name: "次の定義" })
      .disabled,
  ).toBe(true);
  await user.click(welcome.getByRole("button", { name: "前の定義" }));
  expect(
    welcome.queryByRole("button", {
      name: "messages_zh_Hant.properties · 7 行",
    }),
  ).toBeNull();
  expect(
    welcome.getByRole<HTMLButtonElement>("button", { name: "前の定義" })
      .disabled,
  ).toBe(true);
  await user.click(welcome.getByRole("button", { name: "次の定義" }));
  await user.click(
    welcome.getByRole("button", { name: "messages_zh_Hant.properties · 7 行" }),
  );
  expect(openLocation).toHaveBeenCalledExactlyOnceWith(
    {
      session: "translation",
      path: "messages_zh_Hant.properties",
      line: 7,
      version: expect.any(String),
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("変更前と変更後の保存版を照合し、改訳が必要な行に絞って記録版の定義を読む", async () => {
  await gitReadLocalText(cwd, ["init", "-q"]);
  const otherKeys = Array.from(
    { length: 76 },
    (_, index) => `key${String(index).padStart(2, "0")}=base\n`,
  ).join("");
  await write(path, "changed=Old text\nremoved=Old definition\n" + otherKeys);
  await write("messages_fr.properties", "changed=Bonjour\n");
  await gitReadLocalText(cwd, ["add", "."]);
  const base = await gitReadLocalText(cwd, ["write-tree"]);
  await write(path, "changed=New text\n" + otherKeys);
  await gitReadLocalText(cwd, ["add", "."]);
  const target = await gitReadLocalText(cwd, ["write-tree"]);
  await write("messages_fr.properties", "changed=Live, outside snapshot\n");
  const { user, open, openLocation, invoke } = setup({ base, target });
  const dialog = await open();
  expect(await dialog.findByRole("row", { name: /changed/ })).toBeTruthy();
  expect(dialog.queryByRole("row", { name: /removed/ })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "次へ" }));
  const removed = within(dialog.getByRole("row", { name: /removed/ }));
  expect(removed.getByText("Old definition")).toBeTruthy();
  expect(removed.getByText("定義なし")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "前へ" }));
  expect(dialog.getByRole("row", { name: /key00/ })).toBeTruthy();
  await user.click(
    dialog.getByRole("checkbox", { name: "基準文が変わり、訳文は同じ" }),
  );
  expect(dialog.getAllByRole("row")).toHaveLength(2);
  const changed = within(dialog.getByRole("row", { name: /changed/ }));
  expect(changed.getByText("Old text")).toBeTruthy();
  expect(changed.getByText("New text")).toBeTruthy();
  expect(changed.getByText("Bonjour")).toBeTruthy();
  const definition = changed.getByRole("button", {
    name: "messages_fr.properties · 1 行",
  });
  await user.click(definition);
  const source = within(dialog.getByRole("region", { name: "定義行" }));
  expect(
    source.getByText(`messages_fr.properties:1 · ${target.slice(0, 8)}`),
  ).toBeTruthy();
  expect(source.getByText("changed=Bonjour")).toBeTruthy();
  const back = source.getByRole("button", { name: "比較に戻る" });
  expect(document.activeElement).toBe(back);
  await user.click(back);
  expect(document.activeElement).toBe(definition);
  await user.type(
    dialog.getByRole("textbox", { name: "キーで絞り込み" }),
    "unmatched",
  );
  expect(dialog.getByText("該当するキーがありません。")).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "resourceBundle",
    "translation",
    { path, review: { base, target } },
  );
  expect(openLocation).not.toHaveBeenCalled();
});

it("誤った翻訳を修正して再読み込みでき、編集中は定義行への移動を止める", async () => {
  await write(path, "coffee=Coffee\n");
  await write("messages_fr.properties", "# French\ncoffee=\\uXXZZ\n");
  const { user, open, openLocation } = setup();
  const dialog = await open();
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "messages_fr.properties:2 · Unicode エスケープが不正です。",
  );
  expect(
    dialog.getByRole<HTMLSelectElement>("combobox", { name: "ロケール" }).value,
  ).toBe("fr");

  await write("messages_fr.properties", "coffee=café\n");
  await user.click(dialog.getByRole("button", { name: "再読み込み" }));
  const definition = await dialog.findByRole("button", {
    name: "messages_fr.properties · 1 行",
  });
  openLocation.mockImplementationOnce(async (_location, _signal, report) => {
    report("編集中のファイルを保存してください。");
    return false;
  });
  await user.click(definition);
  expect((await dialog.findByRole("alert")).textContent).toBe(
    "編集中のファイルを保存してください。",
  );
  await user.click(definition);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("ロケールが消えたら選択を保ち、親の候補に戻ったことを表示する", async () => {
  await Promise.all([
    write(path, "welcome=Welcome\n"),
    write("messages_fr.properties", "welcome=Bienvenue\n"),
    write("messages_fr_CA.properties", "welcome=Allô\n"),
  ]);
  const { user, open } = setup();
  const dialog = await open();
  const locale = await dialog.findByRole<HTMLSelectElement>("combobox", {
    name: "ロケール",
  });
  await user.selectOptions(locale, "fr_CA");
  expect(await dialog.findByText("Allô")).toBeTruthy();
  await rm(join(cwd, "messages_fr_CA.properties"));
  await user.click(dialog.getByRole("button", { name: "再読み込み" }));
  expect(
    await dialog.findByText(/fr_CA のファイルが比較先にありません/),
  ).toBeTruthy();
  expect(dialog.getByText("Bienvenue")).toBeTruthy();
  expect(locale.value).toBe("fr_CA");
});

it("候補が見つからない基準バンドルではロケール選択を無効にする", async () => {
  await write(path, "hello=Hello\n");
  await write("messages_fr.properties", "hello=Bonjour\n");
  const { user, open, view, openLocation } = setup();
  view.rerender(
    <ResourceBundles
      session="translation"
      path="messages_fr.properties"
      openLocation={openLocation}
    />,
  );
  const dialog = await open();
  const root = await dialog.findByRole("combobox", { name: "基準バンドル" });
  await user.selectOptions(root, "messages_fr.properties");
  await dialog.findByText(
    "この基準バンドルのロケールファイルが見つかりません。",
  );
  expect(
    dialog.getByRole<HTMLSelectElement>("combobox", { name: "ロケール" })
      .disabled,
  ).toBe(true);
  expect(dialog.queryByRole("table")).toBeNull();
});

it("再読込で保留中のエディター移動を取り消し、遅れて成功しても比較画面を閉じない", async () => {
  await write(path, "key=Base\n");
  await write(
    "messages_fr.properties",
    Uint8Array.from("key=Gruß\n", (character) => character.charCodeAt(0)),
  );
  const { user, open, openLocation } = setup();
  const dialog = await open();
  await user.click(
    await dialog.findByRole("button", {
      name: "messages_fr.properties · 1 行",
    }),
  );
  const source = within(dialog.getByRole("region", { name: "定義行" }));
  expect(
    source.getByText("messages_fr.properties:1 · iso-8859-1"),
  ).toBeTruthy();
  expect(source.getByText("key=Gruß")).toBeTruthy();
  expect(openLocation).not.toHaveBeenCalled();
  await user.click(source.getByRole("button", { name: "比較に戻る" }));
  const pendingNavigation = deferred<boolean>();
  openLocation.mockReturnValueOnce(pendingNavigation.promise);
  await user.click(
    dialog.getByRole("button", { name: "messages.properties · 1 行" }),
  );
  const [, signal] = openLocation.mock.calls[0];
  expect(signal.aborted).toBe(false);
  await user.click(dialog.getByRole("button", { name: "再読み込み" }));
  expect(signal.aborted).toBe(true);
  await act(async () => pendingNavigation.resolve(true));
  expect(await dialog.findByText("Gruß")).toBeTruthy();
});

it("基準が消えたロケールも表示し、通信失敗後に再読み込みできる", async () => {
  await write("messages_fr.properties", "hello=Bonjour\n");
  const { user, open, invoke, view, openLocation } = setup();
  view.rerender(
    <ResourceBundles
      session="translation"
      path="messages_fr.properties"
      openLocation={openLocation}
    />,
  );
  invoke.mockRejectedValueOnce(Error("IPC unavailable"));
  const dialog = await open();
  expect((await dialog.findByRole("alert")).textContent).toBe(
    "messages_fr.properties · ファイルを読み込めませんでした。",
  );
  expect(dialog.queryByRole("combobox", { name: "ロケール" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "再読み込み" }));
  expect(
    await dialog.findByText("比較先に基準バンドルがありません。"),
  ).toBeTruthy();
  expect(dialog.getByText("Bonjour")).toBeTruthy();
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("連続して再読み込みしても古い応答のロケールを表示しない", async () => {
  await write(path, "hello=Hello\n");
  await write("messages_fr.properties", "hello=Bonjour\n");
  const { user, open, invoke } = setup();
  const older = deferred<Awaited<ReturnType<typeof resourceBundleReport>>>();
  invoke.mockReturnValueOnce(older.promise);
  const dialog = await open();
  await user.click(dialog.getByRole("button", { name: "再読み込み" }));
  expect(await dialog.findByText("Bonjour")).toBeTruthy();
  await act(async () => {
    older.resolve({
      issue: "changed",
      path,
      choices: { root: path, roots: [path], locale: "ja", locales: ["ja"] },
    });
  });
  expect(dialog.getByText("Bonjour")).toBeTruthy();
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(
    dialog.getByRole<HTMLSelectElement>("combobox", { name: "ロケール" }).value,
  ).toBe("fr");
});
