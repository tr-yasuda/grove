// @vitest-environment jsdom
import {
  cleanup,
  waitFor,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { selectedBinaryVersion } from "../../shared/bridge.ts";
import { BinaryComparison } from "./BinaryComparison.tsx";
import { indexInWorker } from "./binaryDiff.ts";

vi.mock("../../shared/bridge.ts", () => ({
  selectedBinaryVersion: vi.fn(async () => "v1"),
}));
vi.mock("./binaryDiff.ts", () => ({ indexInWorker: vi.fn() }));
vi.mock("./BinaryDiffView.tsx", () => ({
  BinaryDiffView: ({
    left,
    right,
  }: {
    left: Uint8Array;
    right: Uint8Array;
  }) => (
    <output>
      {left[0]} 対 {right[0]}
    </output>
  ),
}));
vi.mock("../../shared/Modal.tsx", () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function file(value: number, name = "a.bin") {
  return new File([new Uint8Array([value])], name);
}
const index = {
  differentBytes: 1,
  firstDifference: 0,
  changedPages: new Uint32Array([0]),
};
it("同名でも左右の選択順を保ち、入れ替えで元のバイトを再読込しない", async () => {
  vi.mocked(indexInWorker).mockResolvedValue(index);
  const user = userEvent.setup();
  render(<BinaryComparison onClose={vi.fn()} />);
  await user.upload(screen.getByLabelText("左のファイル"), file(0));
  await user.upload(screen.getByLabelText("右のファイル"), file(255));
  expect(await screen.findByText("0 対 255")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  expect(screen.getByText("255 対 0")).toBeTruthy();
  expect(indexInWorker).toHaveBeenCalledTimes(1);
});
it("別ファイルへの差し替え後は古い比較を止めて完了通知を無視する", async () => {
  const first = deferred<typeof index>();
  vi.mocked(indexInWorker)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(index);
  const user = userEvent.setup();
  render(<BinaryComparison onClose={vi.fn()} />);
  await user.upload(screen.getByLabelText("左のファイル"), file(1));
  await user.upload(screen.getByLabelText("右のファイル"), file(2));
  await waitFor(() => expect(indexInWorker).toHaveBeenCalledOnce());
  const signal = vi.mocked(indexInWorker).mock.calls[0][2];
  fireEvent.drop(screen.getByLabelText("右のファイル"), {
    dataTransfer: { files: [file(3)] },
  });
  expect(await screen.findByText("1 対 3")).toBeTruthy();
  expect(signal.aborted).toBe(true);
  await act(() => first.resolve(index));
  expect(screen.queryByText("1 対 2")).toBeNull();
});
it("複数のドロップや上限超過では古い一致を隠し、ファイルを選び直せる", async () => {
  vi.mocked(indexInWorker).mockResolvedValue(index);
  const user = userEvent.setup();
  render(<BinaryComparison onClose={vi.fn()} />);
  const left = screen.getByLabelText("左のファイル");
  await user.upload(left, file(1));
  await user.upload(screen.getByLabelText("右のファイル"), file(1));
  expect(await screen.findByText("1 対 1")).toBeTruthy();
  fireEvent.drop(left, { dataTransfer: { files: [file(5), file(6)] } });
  expect(screen.getByRole("alert").textContent).toContain("1件だけ");
  expect(screen.queryByText("1 対 1")).toBeNull();
  await user.upload(
    left,
    new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big"),
  );
  expect(screen.getByRole("alert").textContent).toContain("8 MiB");
  await user.upload(left, file(3));
  expect(await screen.findByText("3 対 1")).toBeTruthy();
});
it("読めないファイルでは比較せず Worker の失敗時にも不完全な結果を出さない", async () => {
  vi.mocked(indexInWorker).mockRejectedValue(Error("worker"));
  const user = userEvent.setup();
  const close = vi.fn();
  render(<BinaryComparison onClose={close} />);
  const broken = file(7);
  vi.spyOn(broken, "slice").mockImplementation(() => {
    throw Error("unavailable");
  });
  await user.upload(screen.getByLabelText("左のファイル"), broken);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "読み取れません",
  );
  expect(indexInWorker).not.toHaveBeenCalled();
  await user.upload(screen.getByLabelText("左のファイル"), file(1));
  await user.upload(screen.getByLabelText("右のファイル"), file(2));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "比較を完了できません",
  );
  expect(screen.queryByText("1 対 2")).toBeNull();
  await user.click(screen.getByRole("button", { name: "比較を閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});
it("読み込み中に同じサイズの別ファイルへ差し替わった場合は比較しない", async () => {
  const user = userEvent.setup();
  render(<BinaryComparison onClose={vi.fn()} />);
  vi.mocked(selectedBinaryVersion)
    .mockResolvedValueOnce("before")
    .mockResolvedValueOnce("after");
  await user.upload(screen.getByLabelText("左のファイル"), file(0));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "読み取れません",
  );
  expect(indexInWorker).not.toHaveBeenCalled();
});

it("選択時の検査を通らないファイルは開かず、古い検査応答も採用しない", async () => {
  const pending = deferred<string>();
  vi.mocked(selectedBinaryVersion)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined);
  const user = userEvent.setup();
  render(<BinaryComparison onClose={vi.fn()} />);
  const input = screen.getByLabelText("左のファイル");
  const first = file(8);
  const slice = vi.spyOn(first, "slice");
  await user.upload(input, first);
  await user.upload(input, file(7));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "通常ファイル",
  );
  await act(() => pending.resolve("late"));
  expect(slice).not.toHaveBeenCalled();
  expect(indexInWorker).not.toHaveBeenCalled();
});
it("申告サイズより短い結果は表示しない", async () => {
  const source = file(7);
  vi.spyOn(source, "slice").mockReturnValue(new Blob([]));
  render(<BinaryComparison onClose={vi.fn()} />);
  await userEvent.upload(screen.getByLabelText("左のファイル"), source);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "読み取れません",
  );
});
