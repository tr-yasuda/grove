// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";
import { GitRevisionDiff } from "./GitRevisionDiff.tsx";

vi.mock("../editor/binaryDiff.ts", async () => {
  const actual = await vi.importActual<
    typeof import("../editor/binaryDiff.ts")
  >("../editor/binaryDiff.ts");
  return {
    ...actual,
    indexInWorker: async (left: Uint8Array, right: Uint8Array) =>
      actual.indexBytes(left, right),
  };
});
vi.mock("../editor/monaco.ts", () => ({ language: () => "plaintext" }));
vi.mock("../editor/ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: ({
    before,
    after,
    originalLabel,
    modifiedLabel,
  }: ComponentProps<typeof ReadOnlyDiff>) => (
    <>
      <section aria-label={originalLabel}>{before}</section>
      <section aria-label={modifiedLabel}>{after}</section>
    </>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const before = "a".repeat(40);
const after = "b".repeat(40);
const props = {
  session: "release",
  before,
  after,
  file: { oldPath: "old.txt", path: "renamed.txt", status: "R" },
};

it("固定したコミットと改名前後のパスで読み取り、本文のBOMを保持する", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method !== "gitRevisionContents") throw Error("Unexpected call");
    return {
      before: {
        kind: "file",
        id: before,
        bytes: Uint8Array.of(239, 187, 191, 65),
      },
      after: { kind: "file", id: after, bytes: Uint8Array.of(66) },
    };
  });
  vi.stubGlobal("grove", { invoke });

  render(<GitRevisionDiff {...props} />);

  expect(
    (await screen.findByRole("region", { name: "変更前の本文" })).textContent,
  ).toBe("\uFEFFA");
  expect(screen.getByRole("region", { name: "変更後の本文" }).textContent).toBe(
    "B",
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "gitRevisionContents",
    "release",
    before,
    after,
    "old.txt",
    "renamed.txt",
    expect.stringMatching(/^[a-f\d-]{36}$/),
  );
});

it.each([0, 255])(
  "片側のバイト %i がテキストとして扱えない場合にバイト比較を開く",
  async (byte) => {
    vi.stubGlobal("grove", {
      invoke: vi.fn(async () => ({
        before: { kind: "file", id: before, bytes: Uint8Array.of(byte, 65) },
        after: { kind: "file", id: after, bytes: Uint8Array.of(65, 65) },
      })),
    });
    render(<GitRevisionDiff {...props} />);
    expect(await screen.findByText("1 バイトが異なります。")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "変更前の本文" })).toBeNull();
  },
);

it("テキストをバイトで比較してから元の表示に戻れる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async () => ({
      before: { kind: "file", id: before, bytes: Uint8Array.of(65, 13, 10) },
      after: { kind: "file", id: after, bytes: Uint8Array.of(65, 10) },
    })),
  });
  const user = userEvent.setup();
  render(<GitRevisionDiff {...props} />);
  const byteToggle = await screen.findByRole("button", {
    name: "バイトで比較",
  });
  await user.click(byteToggle);
  expect(await screen.findByText("2 バイトが異なります。")).toBeTruthy();

  const textToggle = screen.getByRole("button", { name: "テキストで比較" });
  expect(document.activeElement).toBe(textToggle);
  await user.click(textToggle);
  expect(
    screen.getByText(
      "本文の違いは改行コードだけです。差分欄では改行コードをそろえて表示します。",
    ),
  ).toBeTruthy();
});

it("比較元に存在しないファイルを0バイトのファイルと区別する", async () => {
  const invoke = vi.fn(async () => ({
    before: { kind: "absent" },
    after: { kind: "file", id: after, bytes: new Uint8Array() },
  }));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<GitRevisionDiff {...props} file={{ ...props.file, status: "A" }} />);

  const base = await screen.findByRole("region", { name: "比較元（左）" });
  const target = screen.getByRole("region", { name: "比較先（右）" });
  expect(within(base).getByText("ファイルなし")).toBeTruthy();
  expect(within(target).getByText("0 B")).toBeTruthy();
  expect(within(target).getByText("renamed.txt")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionContents",
    "release",
    before,
    after,
    null,
    "renamed.txt",
    expect.any(String),
  );
  await user.click(screen.getByRole("button", { name: "バイトで比較" }));
  expect(await screen.findByText("比較するバイトはありません。")).toBeTruthy();
  expect(screen.queryByText("ファイルの内容は同じです。")).toBeNull();
});

it("比較できない両側のオブジェクト ID と取得できたサイズを示す", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async () => ({
      before: { kind: "missing", id: before },
      after: { kind: "large", id: after, size: 8388609 },
    })),
  });
  render(<GitRevisionDiff {...props} />);
  const base = await screen.findByRole("region", { name: "比較元（左）" });
  const target = screen.getByRole("region", { name: "比較先（右）" });
  expect(
    within(base).getByText("オブジェクトがローカルにありません"),
  ).toBeTruthy();
  expect(within(base).getByText(before)).toBeTruthy();
  expect(within(target).getByText("8 MiB を超えています")).toBeTruthy();
  expect(within(target).getByText("8,388,609 B")).toBeTruthy();
  expect(within(target).getByText(after)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "バイトで比較" })).toBeNull();
  expect(screen.queryByRole("region", { name: "変更前の本文" })).toBeNull();
});

it("リンク先のパスとサブモジュールのコミットを従来どおり読める", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async () => ({
      before: {
        kind: "symlink",
        id: before,
        bytes: new TextEncoder().encode("../source"),
      },
      after: { kind: "submodule", id: after },
    })),
  });
  render(<GitRevisionDiff {...props} />);
  const base = await screen.findByRole("region", { name: "比較元（左）" });
  const target = screen.getByRole("region", { name: "比較先（右）" });
  expect(within(base).getByText("シンボリックリンク")).toBeTruthy();
  expect(within(target).getByText("サブモジュール")).toBeTruthy();
  expect(screen.getByRole("region", { name: "変更前の本文" }).textContent).toBe(
    "../source",
  );
  expect(screen.getByRole("region", { name: "変更後の本文" }).textContent).toBe(
    `Subproject commit ${after}\n`,
  );
});

it("読み込み中に閉じるとその比較のリクエストを取り消す", () => {
  const pending = deferred<void>();
  const invoke = vi.fn((method: string, ..._args: unknown[]) =>
    method === "gitRevisionContents" ? pending.promise : Promise.resolve(),
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<GitRevisionDiff {...props} />);
  const request = invoke.mock.calls[0]?.[6];
  expect(request).toEqual(expect.any(String));

  view.unmount();
  expect(invoke).toHaveBeenLastCalledWith(
    "gitCommitHistoryCancel",
    "release",
    request,
  );
});

it.each([true, false])(
  "サブモジュールと通常ファイルの型変更ではコミットIDとファイル側のバイトを残す（比較元がリンク %s）",
  async (baseIsSubmodule) => {
    const link = { kind: "submodule", id: before };
    const file = { kind: "file", id: after, bytes: Uint8Array.of(0, 255) };
    vi.stubGlobal("grove", {
      invoke: vi.fn(async () =>
        baseIsSubmodule
          ? { before: link, after: file }
          : { before: file, after: link },
      ),
    });
    render(
      <GitRevisionDiff
        {...props}
        file={{ oldPath: "mixed.bin", path: "mixed.bin", status: "T" }}
      />,
    );
    expect(await screen.findByText(before)).toBeTruthy();
    expect(await screen.findByText("FF")).toBeTruthy();
    expect(
      screen.getByText(/サブモジュールにはファイルのバイト列がありません/),
    ).toBeTruthy();
  },
);
